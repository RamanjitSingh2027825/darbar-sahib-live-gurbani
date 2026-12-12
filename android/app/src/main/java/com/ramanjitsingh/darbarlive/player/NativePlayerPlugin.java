package com.ramanjitsingh.darbarlive.player;

import android.content.ComponentName;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import androidx.mediarouter.app.MediaRouteChooserDialog;
import androidx.mediarouter.app.MediaRouteControllerDialog;
import androidx.mediarouter.media.MediaRouteSelector;
import androidx.mediarouter.media.MediaRouter;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.cast.CastMediaControlIntent;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.common.util.concurrent.MoreExecutors;

import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/**
 * Bridge between the web UI and {@link PlaybackService}. All playback goes through a
 * MediaController, so the same session also serves the lock screen, Android Auto and Cast.
 */
@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {
    private ListenableFuture<MediaController> controllerFuture;
    @Nullable private MediaController controller;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<Runnable> pending = new ArrayList<>();
    @Nullable private StreamRecorder recorder;

    @Override
    public void load() {
        connect();
    }

    private void connect() {
        SessionToken token = new SessionToken(getContext(), new ComponentName(getContext(), PlaybackService.class));
        controllerFuture = new MediaController.Builder(getContext(), token).buildAsync();
        controllerFuture.addListener(() -> {
            try {
                controller = controllerFuture.get();
                controller.addListener(new Player.Listener() {
                    @Override
                    public void onEvents(@NonNull Player player, @NonNull Player.Events events) {
                        emitState();
                    }
                });
                for (Runnable r : pending) r.run();
                pending.clear();
                emitState();
            } catch (Exception e) {
                controller = null;
            }
        }, MoreExecutors.directExecutor());
    }

    /** Runs now if connected, otherwise once the controller is ready. */
    private void withController(Runnable r) {
        handler.post(() -> {
            if (controller != null) r.run();
            else pending.add(r);
        });
    }

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            emitState();
            if (controller != null && controller.isPlaying()) handler.postDelayed(this, 1000);
        }
    };

    private JSObject stateObject() {
        JSObject o = new JSObject();
        MediaController c = controller;
        PlaybackService svc = PlaybackService.getInstance();
        if (c == null) {
            o.put("ready", false);
            return o;
        }
        o.put("ready", true);
        o.put("isPlaying", c.isPlaying());
        o.put("playWhenReady", c.getPlayWhenReady());
        String st;
        switch (c.getPlaybackState()) {
            case Player.STATE_BUFFERING: st = "buffering"; break;
            case Player.STATE_READY: st = "ready"; break;
            case Player.STATE_ENDED: st = "ended"; break;
            default: st = "idle";
        }
        o.put("playbackState", st);
        o.put("positionMs", c.getCurrentPosition());
        long dur = c.getDuration();
        o.put("durationMs", dur == C.TIME_UNSET ? -1 : dur);
        // Media3 reports index 0 even for an empty playlist; the UI needs -1 for "nothing loaded".
        o.put("index", c.getMediaItemCount() == 0 ? -1 : c.getCurrentMediaItemIndex());
        MediaItem item = c.getCurrentMediaItem();
        o.put("mediaId", item != null ? item.mediaId : null);
        PlaybackException err = c.getPlayerError();
        o.put("error", err != null ? err.getErrorCodeName() : null);
        o.put("reconnecting", svc != null && svc.isReconnecting());
        o.put("sleepAtMs", svc != null ? svc.getSleepAtMs() : 0);
        o.put("isCasting", c.getDeviceInfo().playbackType == androidx.media3.common.DeviceInfo.PLAYBACK_TYPE_REMOTE);
        o.put("recording", recorder != null);
        o.put("recordedBytes", recorder != null ? recorder.getBytes() : 0);
        return o;
    }

    private void emitState() {
        handler.post(() -> {
            notifyListeners("state", stateObject());
            handler.removeCallbacks(ticker);
            if (controller != null && (controller.isPlaying() || recorder != null)) handler.postDelayed(ticker, 1000);
        });
    }

    private static MediaItem toItem(JSONObject o) {
        String url = o.optString("url");
        String id = o.optString("id", url);
        String title = o.optString("title", "Darbar Sahib Live");
        String artist = o.optString("artist", null);
        String art = o.optString("artworkUrl", null);
        MediaMetadata.Builder md = new MediaMetadata.Builder()
                .setTitle(title).setDisplayTitle(title).setArtist(artist)
                .setIsPlayable(true).setIsBrowsable(false);
        if (art != null && !art.isEmpty()) md.setArtworkUri(Uri.parse(art));
        return new MediaItem.Builder()
                .setMediaId(id)
                .setUri(url)
                .setRequestMetadata(new MediaItem.RequestMetadata.Builder().setMediaUri(Uri.parse(url)).build())
                .setMediaMetadata(md.build())
                .build();
    }

    // ------------------------------------------------------------------
    // Playback
    // ------------------------------------------------------------------

    @PluginMethod
    public void setQueue(PluginCall call) {
        JSArray arr = call.getArray("items");
        int start = call.getInt("startIndex", 0);
        long pos = call.getLong("startPositionMs", 0L);
        boolean play = call.getBoolean("playWhenReady", true);
        List<MediaItem> items = new ArrayList<>();
        try {
            for (int i = 0; i < arr.length(); i++) items.add(toItem(arr.getJSONObject(i)));
        } catch (Exception e) {
            call.reject("Invalid items", e);
            return;
        }
        withController(() -> {
            controller.setMediaItems(items, Math.max(0, start), pos);
            controller.prepare();
            controller.setPlayWhenReady(play);
            call.resolve();
        });
    }

    @PluginMethod
    public void updateMetadata(PluginCall call) {
        String title = call.getString("title");
        String artist = call.getString("artist");
        withController(() -> {
            int idx = controller.getCurrentMediaItemIndex();
            MediaItem cur = controller.getCurrentMediaItem();
            if (cur == null) { call.resolve(); return; }
            MediaMetadata md = cur.mediaMetadata.buildUpon()
                    .setTitle(title != null ? title : cur.mediaMetadata.title)
                    .setDisplayTitle(title != null ? title : cur.mediaMetadata.title)
                    .setArtist(artist != null ? artist : cur.mediaMetadata.artist)
                    .build();
            // Same URI: Media3 updates the metadata without restarting playback.
            controller.replaceMediaItem(idx, cur.buildUpon().setMediaMetadata(md).build());
            call.resolve();
        });
    }

    /**
     * Turn the player's audio-focus handling off while the speech recogniser listens
     * through the microphone, so the kirtan keeps playing for the mic to hear.
     */
    @PluginMethod
    public void setAudioFocusHandling(PluginCall call) {
        boolean handle = call.getBoolean("enabled", true);
        withController(() -> {
            if (controller.isCommandAvailable(Player.COMMAND_SET_AUDIO_ATTRIBUTES)) {
                controller.setAudioAttributes(new androidx.media3.common.AudioAttributes.Builder()
                        .setUsage(C.USAGE_MEDIA)
                        .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                        .build(), handle);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void play(PluginCall call) {
        withController(() -> {
            if (controller.getPlayerError() != null || controller.getPlaybackState() == Player.STATE_IDLE) {
                controller.prepare();
            }
            controller.play();
            call.resolve();
        });
    }

    @PluginMethod
    public void pause(PluginCall call) { withController(() -> { controller.pause(); call.resolve(); }); }

    @PluginMethod
    public void stop(PluginCall call) { withController(() -> { controller.stop(); controller.clearMediaItems(); call.resolve(); }); }

    @PluginMethod
    public void retry(PluginCall call) {
        withController(() -> {
            PlaybackService svc = PlaybackService.getInstance();
            if (svc != null) svc.retryNow();
            else { controller.prepare(); controller.play(); }
            call.resolve();
        });
    }

    @PluginMethod
    public void seekTo(PluginCall call) {
        long ms = call.getLong("positionMs", 0L);
        withController(() -> { controller.seekTo(ms); call.resolve(); });
    }

    @PluginMethod
    public void skipTo(PluginCall call) {
        int index = call.getInt("index", 0);
        withController(() -> { controller.seekToDefaultPosition(index); controller.play(); call.resolve(); });
    }

    @PluginMethod
    public void next(PluginCall call) { withController(() -> { controller.seekToNextMediaItem(); call.resolve(); }); }

    @PluginMethod
    public void previous(PluginCall call) { withController(() -> { controller.seekToPreviousMediaItem(); call.resolve(); }); }

    @PluginMethod
    public void setRepeatMode(PluginCall call) {
        String mode = call.getString("mode", "off");
        int m = "one".equals(mode) ? Player.REPEAT_MODE_ONE : "all".equals(mode) ? Player.REPEAT_MODE_ALL : Player.REPEAT_MODE_OFF;
        withController(() -> { controller.setRepeatMode(m); call.resolve(); });
    }

    @PluginMethod
    public void setSleepTimer(PluginCall call) {
        int minutes = call.getInt("minutes", 0);
        withController(() -> {
            PlaybackService svc = PlaybackService.getInstance();
            if (svc != null) svc.setSleepTimer(minutes);
            emitState();
            call.resolve();
        });
    }

    @PluginMethod
    public void getState(PluginCall call) {
        handler.post(() -> call.resolve(stateObject()));
    }

    // ------------------------------------------------------------------
    // Android Auto catalog
    // ------------------------------------------------------------------

    @PluginMethod
    public void setCatalog(PluginCall call) {
        JSObject data = call.getObject("catalog", new JSObject());
        Catalog.save(getContext(), data.toString());
        call.resolve();
    }

    // ------------------------------------------------------------------
    // Live stream recording (byte-for-byte MP3, constant memory)
    // ------------------------------------------------------------------

    @PluginMethod
    public void startRecording(PluginCall call) {
        String url = call.getString("url");
        String path = call.getString("path");
        if (url == null || path == null) { call.reject("url and path are required"); return; }
        if (recorder != null) { call.reject("Already recording"); return; }
        if (path.startsWith("file://")) path = Uri.parse(path).getPath();
        Double fraction = call.getDouble("startFraction");
        Double duration = call.getDouble("durationSec");
        recorder = (fraction != null && duration != null && duration > 0)
                ? new StreamRecorder(url, new File(path), fraction, duration)
                : new StreamRecorder(url, new File(path));
        recorder.start();
        emitState();
        call.resolve();
    }

    @PluginMethod
    public void stopRecording(PluginCall call) {
        StreamRecorder r = recorder;
        recorder = null;
        if (r == null) { call.reject("Not recording"); return; }
        new Thread(() -> {
            long bytes = r.stop();
            JSObject res = new JSObject();
            res.put("path", r.getFile().getAbsolutePath());
            res.put("bytes", bytes);
            res.put("format", r.getFormat());
            call.resolve(res);
            emitState();
        }).start();
    }

    /** Saves a short slice of an archive MP3 (used as the audio for Status videos). */
    @PluginMethod
    public void downloadSegment(PluginCall call) {
        String url = call.getString("url");
        String path = call.getString("path");
        double fraction = call.getDouble("startFraction", 0.0);
        double duration = call.getDouble("durationSec", 0.0);
        double seconds = call.getDouble("seconds", 70.0);
        if (url == null || path == null) { call.reject("url and path are required"); return; }
        String p = path.startsWith("file://") ? Uri.parse(path).getPath() : path;
        new Thread(() -> {
            try {
                long n = StreamRecorder.downloadSegment(url, new File(p), fraction, duration, seconds);
                JSObject res = new JSObject();
                res.put("bytes", n);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Could not fetch audio: " + e.getMessage());
            }
        }).start();
    }

    // ------------------------------------------------------------------
    // Chromecast / smart TV
    // ------------------------------------------------------------------

    @PluginMethod
    public void showCastPicker(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                MediaRouter router = MediaRouter.getInstance(getContext());
                MediaRouteSelector selector = new MediaRouteSelector.Builder()
                        .addControlCategory(CastMediaControlIntent.categoryForCast(
                                new GurbaniCastOptionsProvider().getCastOptions(getContext()).getReceiverApplicationId()))
                        .build();
                MediaRouter.RouteInfo selected = router.getSelectedRoute();
                if (!selected.isDefaultOrBluetooth() && selected.matchesSelector(selector)) {
                    new MediaRouteControllerDialog(getActivity()).show();
                } else {
                    MediaRouteChooserDialog d = new MediaRouteChooserDialog(getActivity());
                    d.setRouteSelector(selector);
                    d.show();
                }
                call.resolve();
            } catch (Throwable t) {
                call.reject("Cast is not available on this device: " + t.getMessage());
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (controllerFuture != null) MediaController.releaseFuture(controllerFuture);
        controller = null;
        super.handleOnDestroy();
    }
}
