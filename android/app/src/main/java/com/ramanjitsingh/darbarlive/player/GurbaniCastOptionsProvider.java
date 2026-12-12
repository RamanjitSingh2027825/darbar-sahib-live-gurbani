package com.ramanjitsingh.darbarlive.player;

import android.content.Context;

import com.google.android.gms.cast.CastMediaControlIntent;
import com.google.android.gms.cast.framework.CastOptions;
import com.google.android.gms.cast.framework.OptionsProvider;
import com.google.android.gms.cast.framework.SessionProvider;
import com.ramanjitsingh.darbarlive.R;

import java.util.List;

/**
 * Chromecast setup. With a receiver App ID in res/values/strings.xml
 * (cast_receiver_app_id) the TV runs our Gurbani receiver, which plays the kirtan
 * and shows the verses. Without one it falls back to Google's Default Media
 * Receiver: audio only, no verses.
 */
public class GurbaniCastOptionsProvider implements OptionsProvider {
    @Override
    public CastOptions getCastOptions(Context context) {
        String id = context.getString(R.string.cast_receiver_app_id).trim();
        if (id.isEmpty()) id = CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID;
        return new CastOptions.Builder()
                .setReceiverApplicationId(id)
                .setResumeSavedSession(true)
                .setStopReceiverApplicationWhenEndingSession(true)
                .build();
    }

    @Override
    public List<SessionProvider> getAdditionalSessionProviders(Context context) { return null; }

    public static boolean hasGurbaniReceiver(Context context) {
        return !context.getString(R.string.cast_receiver_app_id).trim().isEmpty();
    }
}
