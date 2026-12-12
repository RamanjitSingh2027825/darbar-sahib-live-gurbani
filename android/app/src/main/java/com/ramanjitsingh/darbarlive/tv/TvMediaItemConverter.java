package com.ramanjitsingh.darbarlive.tv;

import android.util.Log;

import androidx.annotation.NonNull;
import androidx.media3.cast.DefaultMediaItemConverter;
import androidx.media3.cast.MediaItemConverter;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;

import com.google.android.gms.cast.MediaQueueItem;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * When the live kirtan is cast, send the TV our verse video (see TvStream)
 * instead of the plain audio stream. Recordings and Hukamnama cast as before.
 */
public final class TvMediaItemConverter implements MediaItemConverter {
    private final DefaultMediaItemConverter base = new DefaultMediaItemConverter();
    /** Video URL -> the original live item, so switching back to the phone plays the normal stream. */
    private final Map<String, MediaItem> originals = new ConcurrentHashMap<>();

    @NonNull
    @Override
    public MediaQueueItem toMediaQueueItem(@NonNull MediaItem item) {
        MediaItem.LocalConfiguration lc = item.localConfiguration;
        if (TvStream.enabled && lc != null && item.mediaId.startsWith("live:")) {
            String url = TvStream.get().start(lc.uri.toString());
            if (url != null) {
                originals.put(url, item);
                // Marked live (streamType LIVE on the TV) with a short target delay, so the
                // receiver keeps a small buffer and verse changes show sooner.
                MediaItem tv = item.buildUpon().setUri(url).setMimeType(MimeTypes.VIDEO_MP4)
                        .setLiveConfiguration(new MediaItem.LiveConfiguration.Builder()
                                .setTargetOffsetMs(1000).setMinOffsetMs(500).setMaxOffsetMs(3000).build())
                        .build();
                Log.i("TvStream", "casting verse video " + url);
                return base.toMediaQueueItem(tv);
            }
        }
        return base.toMediaQueueItem(item);
    }

    @NonNull
    @Override
    public MediaItem toMediaItem(@NonNull MediaQueueItem q) {
        MediaItem m = base.toMediaItem(q);
        MediaItem.LocalConfiguration lc = m.localConfiguration;
        MediaItem o = lc == null ? null : originals.get(lc.uri.toString());
        return o != null ? o : m;
    }
}
