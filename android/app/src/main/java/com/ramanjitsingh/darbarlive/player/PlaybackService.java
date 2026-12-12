package com.ramanjitsingh.darbarlive.player;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.cast.Cast;
import androidx.media3.cast.CastPlayer;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.session.LibraryResult;
import androidx.media3.session.MediaLibraryService;
import androidx.media3.session.MediaSession;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import com.ramanjitsingh.darbarlive.MainActivity;

import java.util.ArrayList;
import java.util.List;

/**
 * Native playback service.
 *
 * - Keeps audio playing with the screen off / app in background (foreground media service).
 * - Lock-screen, notification, Bluetooth and headset controls (MediaSession).
 * - Auto-reconnects the live stream after network drops, with backoff.
 * - Android Auto browsing (MediaLibraryService).
 * - Chromecast: CastPlayer moves playback to a Cast device and back automatically.
 */
public class PlaybackService extends MediaLibraryService {
    private static final String TAG = "DarbarPlayback";
    private static final long[] BACKOFF_MS = {1000, 2000, 4000, 8000, 15000, 30000};

    @Nullable private static PlaybackService instance;

    private ExoPlayer exoPlayer;
    private Player sessionPlayer;
    private MediaLibrarySession session;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private int retryAttempt = 0;
    private boolean reconnecting = false;
    private boolean wantsPlayback = false;
    private Runnable sleepRunnable;
    private long sleepAtMs = 0;
    private ConnectivityManager.NetworkCallback networkCallback;

    @Nullable public static PlaybackService getInstance() { return instance; }
    public boolean isReconnecting() { return reconnecting; }
    public long getSleepAtMs() { return sleepAtMs; }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;

        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent("DarbarSahibLive/1.0 (Android)")
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(15000)
                .setReadTimeoutMs(20000);
        DefaultMediaSourceFactory sources = new DefaultMediaSourceFactory(this)
                .setDataSourceFactory(http)
                // Retry transient network errors inside ExoPlayer before surfacing an error.
                .setLoadErrorHandlingPolicy(new DefaultLoadErrorHandlingPolicy(8));

        exoPlayer = new ExoPlayer.Builder(this)
                .setMediaSourceFactory(sources)
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(C.USAGE_MEDIA)
                        .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                        .build(), /* handleAudioFocus= */ true)
                .setHandleAudioBecomingNoisy(true)   // pause when headphones are unplugged
                .setWakeMode(C.WAKE_MODE_NETWORK)    // keep CPU + Wi-Fi awake while streaming
                .build();
        exoPlayer.addListener(new ReconnectListener());

        sessionPlayer = exoPlayer;
        try {
            // Default Media Receiver: SGPC streams are plain MP3 over HTTPS, so any
            // Chromecast / Google TV / Cast-enabled smart TV can play them directly.
            Cast.getSingletonInstance(this).initialize();
            // Live kirtan is cast as a small video with the verses drawn on it
            // (tv/TvStream), which Google's free Default Media Receiver can show.
            androidx.media3.cast.RemoteCastPlayer remote = new androidx.media3.cast.RemoteCastPlayer.Builder(this)
                    .setMediaItemConverter(new com.ramanjitsingh.darbarlive.tv.TvMediaItemConverter())
                    .build();
            sessionPlayer = new CastPlayer.Builder(this).setLocalPlayer(exoPlayer).setRemotePlayer(remote).build();
        } catch (Throwable t) {
            // Devices without Google Play services: local playback only.
            Log.w(TAG, "Cast unavailable", t);
        }

        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        session = new MediaLibrarySession.Builder(this, sessionPlayer, new LibraryCallback())
                .setSessionActivity(pi)
                .build();

        registerNetworkCallback();
    }

    @Nullable
    @Override
    public MediaLibrarySession onGetSession(@NonNull MediaSession.ControllerInfo controllerInfo) {
        return session;
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        // Keep playing after the app is swiped away; stop if nothing is playing.
        Player p = session != null ? session.getPlayer() : null;
        if (p == null || !p.getPlayWhenReady() || p.getMediaItemCount() == 0) {
            stopSelf();
        }
    }

    @Override
    public void onDestroy() {
        instance = null;
        handler.removeCallbacksAndMessages(null);
        unregisterNetworkCallback();
        if (session != null) {
            session.getPlayer().release();
            if (sessionPlayer != exoPlayer) exoPlayer.release();
            session.release();
            session = null;
        }
        super.onDestroy();
    }

    // ------------------------------------------------------------------
    // Sleep timer (native so it works while the WebView is suspended)
    // ------------------------------------------------------------------

    public void setSleepTimer(int minutes) {
        if (sleepRunnable != null) handler.removeCallbacks(sleepRunnable);
        sleepRunnable = null;
        sleepAtMs = 0;
        if (minutes <= 0) return;
        sleepAtMs = System.currentTimeMillis() + minutes * 60_000L;
        sleepRunnable = () -> {
            sleepAtMs = 0;
            wantsPlayback = false;
            if (session != null) session.getPlayer().pause();
        };
        handler.postDelayed(sleepRunnable, minutes * 60_000L);
    }

    // ------------------------------------------------------------------
    // Auto-reconnect
    // ------------------------------------------------------------------

    private boolean isLiveItem(@Nullable MediaItem item) {
        return item != null && item.mediaId.startsWith("live:");
    }

    private void scheduleRetry() {
        if (!wantsPlayback) return;
        long delay = BACKOFF_MS[Math.min(retryAttempt, BACKOFF_MS.length - 1)];
        retryAttempt++;
        reconnecting = true;
        handler.removeCallbacks(retryRunnable);
        handler.postDelayed(retryRunnable, delay);
    }

    private final Runnable retryRunnable = () -> {
        if (!wantsPlayback) return;
        MediaItem item = exoPlayer.getCurrentMediaItem();
        if (item == null) return;
        Log.i(TAG, "Reconnecting (attempt " + retryAttempt + ")");
        if (isLiveItem(item)) {
            // Rejoin the live edge rather than resuming an old buffer.
            exoPlayer.seekToDefaultPosition();
        }
        exoPlayer.prepare();
        exoPlayer.play();
    };

    /** Called by the plugin for an explicit user "Retry" tap. */
    public void retryNow() {
        retryAttempt = 0;
        wantsPlayback = true;
        handler.removeCallbacks(retryRunnable);
        handler.post(retryRunnable);
    }

    private class ReconnectListener implements Player.Listener {
        @Override
        public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
            // Track the user's intent; ignore transient changes from audio focus or noisy events.
            if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) {
                wantsPlayback = playWhenReady;
                if (!playWhenReady) {
                    handler.removeCallbacks(retryRunnable);
                    reconnecting = false;
                }
            }
        }

        @Override
        public void onPlaybackStateChanged(int state) {
            if (state == Player.STATE_READY) {
                retryAttempt = 0;
                reconnecting = false;
            } else if (state == Player.STATE_ENDED && isLiveItem(exoPlayer.getCurrentMediaItem())) {
                // A live stream should never "end": the server dropped us.
                scheduleRetry();
            }
        }

        @Override
        public void onPlayerError(@NonNull PlaybackException error) {
            Log.w(TAG, "Playback error " + error.getErrorCodeName(), error);
            scheduleRetry();
        }
    }

    private void registerNetworkCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return;
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(@NonNull Network network) {
                handler.post(() -> {
                    // Network is back: retry immediately instead of waiting for the backoff.
                    if (wantsPlayback && (exoPlayer.getPlayerError() != null || reconnecting)) {
                        retryAttempt = 0;
                        handler.removeCallbacks(retryRunnable);
                        handler.post(retryRunnable);
                    }
                });
            }
        };
        try { cm.registerDefaultNetworkCallback(networkCallback); } catch (Exception ignored) { }
    }

    private void unregisterNetworkCallback() {
        if (networkCallback == null) return;
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        try { if (cm != null) cm.unregisterNetworkCallback(networkCallback); } catch (Exception ignored) { }
    }

    // ------------------------------------------------------------------
    // Session / Android Auto library
    // ------------------------------------------------------------------

    private class LibraryCallback implements MediaLibrarySession.Callback {
        @NonNull
        @Override
        public ListenableFuture<LibraryResult<MediaItem>> onGetLibraryRoot(
                @NonNull MediaLibrarySession s, @NonNull MediaSession.ControllerInfo browser, @Nullable LibraryParams params) {
            return Futures.immediateFuture(LibraryResult.ofItem(Catalog.root(), params));
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetChildren(
                @NonNull MediaLibrarySession s, @NonNull MediaSession.ControllerInfo browser, @NonNull String parentId,
                int page, int pageSize, @Nullable LibraryParams params) {
            return Futures.immediateFuture(LibraryResult.ofItemList(Catalog.children(PlaybackService.this, parentId), params));
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<MediaItem>> onGetItem(
                @NonNull MediaLibrarySession s, @NonNull MediaSession.ControllerInfo browser, @NonNull String mediaId) {
            MediaItem item = Catalog.find(PlaybackService.this, mediaId);
            return Futures.immediateFuture(item != null
                    ? LibraryResult.ofItem(item, null)
                    : LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE));
        }

        @NonNull
        @Override
        public ListenableFuture<List<MediaItem>> onAddMediaItems(
                @NonNull MediaSession s, @NonNull MediaSession.ControllerInfo controller, @NonNull List<MediaItem> items) {
            // Items arriving from controllers have no URI attached: resolve them here.
            List<MediaItem> out = new ArrayList<>();
            for (MediaItem item : items) {
                MediaItem resolved = Catalog.resolve(PlaybackService.this, item);
                if (resolved != null) out.add(resolved);
            }
            wantsPlayback = true;
            retryAttempt = 0;
            return Futures.immediateFuture(out);
        }

        @NonNull
        @Override
        public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onPlaybackResumption(
                @NonNull MediaSession s, @NonNull MediaSession.ControllerInfo controller, boolean isForPlayback) {
            // "Resume" from Android Auto / headset / system media controls: go to live Kirtan.
            MediaItem live = Catalog.find(PlaybackService.this, "live:auto");
            List<MediaItem> list = new ArrayList<>();
            if (live != null) list.add(live);
            return Futures.immediateFuture(new MediaSession.MediaItemsWithStartPosition(list, 0, C.TIME_UNSET));
        }
    }
}
