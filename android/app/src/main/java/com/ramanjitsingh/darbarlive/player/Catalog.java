package com.ramanjitsingh.darbarlive.player;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import androidx.annotation.Nullable;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.MimeTypes;

import com.google.common.collect.ImmutableList;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Browse tree for Android Auto and other media browsers. The web app pushes the
 * current live stream URL, liked tracks and daily audio here via the plugin.
 */
final class Catalog {
    private static final String PREFS = "darbar_catalog";
    private static final String KEY = "catalog";

    static final String ROOT = "root";
    static final String LIVE = "folder:live";
    static final String LIKED = "folder:liked";
    static final String DAILY = "folder:daily";

    private Catalog() {}

    static void save(Context ctx, String json) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, json).apply();
    }

    private static JSONObject load(Context ctx) {
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        try { return new JSONObject(p.getString(KEY, "{}")); } catch (Exception e) { return new JSONObject(); }
    }

    static MediaItem root() {
        return folder(ROOT, "Darbar Sahib Live");
    }

    private static MediaItem folder(String id, String title) {
        return new MediaItem.Builder().setMediaId(id).setMediaMetadata(new MediaMetadata.Builder()
                .setTitle(title).setIsBrowsable(true).setIsPlayable(false)
                .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED).build()).build();
    }

    static MediaItem playable(String id, String url, String title, @Nullable String artist) {
        return new MediaItem.Builder()
                .setMediaId(id)
                .setUri(url)
                .setMimeType(MimeTypes.AUDIO_MPEG)
                .setRequestMetadata(new MediaItem.RequestMetadata.Builder().setMediaUri(Uri.parse(url)).build())
                .setMediaMetadata(new MediaMetadata.Builder()
                        .setTitle(title).setArtist(artist).setDisplayTitle(title)
                        .setIsBrowsable(false).setIsPlayable(true)
                        .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC).build())
                .build();
    }

    static ImmutableList<MediaItem> children(Context ctx, String parentId) {
        JSONObject c = load(ctx);
        ImmutableList.Builder<MediaItem> b = ImmutableList.builder();
        switch (parentId) {
            case ROOT:
                b.add(folder(LIVE, "Live Kirtan"), folder(LIKED, "Liked"), folder(DAILY, "Hukamnama & Katha"));
                break;
            case LIVE: {
                MediaItem auto = find(ctx, "live:auto");
                if (auto != null) b.add(auto);
                JSONArray arr = c.optJSONArray("live");
                for (int i = 0; arr != null && i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o != null) b.add(playable(o.optString("id"), o.optString("url"), o.optString("title"), "Sri Harmandir Sahib, Amritsar"));
                }
                break;
            }
            case LIKED:
            case DAILY: {
                JSONArray arr = c.optJSONArray(LIKED.equals(parentId) ? "liked" : "daily");
                for (int i = 0; arr != null && i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o != null) b.add(playable(o.optString("id"), o.optString("url"), o.optString("title"), o.optString("artist", null)));
                }
                break;
            }
            default:
                break;
        }
        return b.build();
    }

    @Nullable
    static MediaItem find(Context ctx, String mediaId) {
        JSONObject c = load(ctx);
        if ("live:auto".equals(mediaId)) {
            String url = c.optString("liveUrl", "https://live.sgpc.net:8443/;");
            return playable("live:auto", url, "Live Kirtan", c.optString("liveArtist", "Sri Harmandir Sahib, Amritsar"));
        }
        for (String key : new String[]{"live", "liked", "daily"}) {
            JSONArray arr = c.optJSONArray(key);
            for (int i = 0; arr != null && i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null && mediaId.equals(o.optString("id"))) {
                    return playable(mediaId, o.optString("url"), o.optString("title"), o.optString("artist", null));
                }
            }
        }
        return null;
    }

    /**
     * Turns an item sent by a controller into a playable item. Controllers do not pass
     * the URI across, so it is taken from requestMetadata.mediaUri when present, else from
     * the media id ("live:<url>", a plain http(s)/file URL), else from the catalog.
     * The item's own title/artist are kept (e.g. the ragi currently on duty).
     */
    @Nullable
    static MediaItem resolve(Context ctx, MediaItem item) {
        Uri uri = item.requestMetadata.mediaUri;
        if (uri == null) {
            String id = item.mediaId.startsWith("live:") ? item.mediaId.substring(5) : item.mediaId;
            if (id.startsWith("http://") || id.startsWith("https://") || id.startsWith("file:")) uri = Uri.parse(id);
        }
        if (uri != null) {
            return item.buildUpon().setUri(uri).setMimeType(MimeTypes.AUDIO_MPEG).build();
        }
        MediaItem found = find(ctx, item.mediaId);
        if (found != null && item.mediaMetadata.title != null) {
            found = found.buildUpon().setMediaMetadata(item.mediaMetadata).build();
        }
        return found;
    }
}
