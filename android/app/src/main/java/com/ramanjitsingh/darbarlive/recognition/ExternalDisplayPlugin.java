package com.ramanjitsingh.darbarlive.recognition;

import android.app.Presentation;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.hardware.display.DisplayManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.util.TypedValue;
import android.view.Display;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import com.google.android.gms.cast.framework.CastContext;
import com.google.android.gms.cast.framework.CastSession;
import com.google.android.gms.cast.framework.SessionManagerListener;
import com.ramanjitsingh.darbarlive.player.GurbaniCastOptionsProvider;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Shows Gurbani on a second screen (HDMI, wireless display / Miracast, or a cast-screen
 * session that exposes a presentation display) while the phone keeps its own UI.
 * The page sends what to show; this class only draws it.
 */
@CapacitorPlugin(name = "ExternalDisplay")
public class ExternalDisplayPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private GurbaniPresentation presentation;
    private DisplayManager dm;
    private JSObject last;

    private final DisplayManager.DisplayListener listener = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) { changed(); }
        @Override public void onDisplayRemoved(int id) {
            if (presentation != null && presentation.getDisplay().getDisplayId() == id) { presentation.dismiss(); presentation = null; }
            changed();
        }
        @Override public void onDisplayChanged(int id) {}
    };

    @Override
    public void load() {
        dm = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        main.post(this::castSession);   // start listening for Chromecast sessions early
        dm.registerDisplayListener(listener, main);
    }

    @Override
    protected void handleOnDestroy() {
        dm.unregisterDisplayListener(listener);
        if (presentation != null) presentation.dismiss();
    }

    private void changed() {
        notifyListeners("displaysChanged", displays());
        // Re-attach automatically when a screen comes back.
        if (presentation == null && last != null && firstDisplay() != null) main.post(() -> show(last));
    }

    private Display firstDisplay() {
        Display[] ds = dm.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION);
        return ds.length > 0 ? ds[0] : null;
    }

    private JSObject displays() {
        Display[] ds = dm.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION);
        JSArray names = new JSArray();
        for (Display d : ds) names.put(d.getName());
        JSObject o = new JSObject();
        o.put("count", ds.length);
        o.put("names", names);
        o.put("showing", presentation != null);
        return o;
    }

    @PluginMethod
    public void getDisplays(PluginCall call) { call.resolve(displays()); }

    /** Shows or updates the second screen. Resolves { shown:false } when no screen is connected. */
    @PluginMethod
    public void update(PluginCall call) {
        JSObject data = call.getData();
        last = data;
        com.ramanjitsingh.darbarlive.tv.TvStream.enabled = data.optBoolean("chromecastVerses", true);
        com.ramanjitsingh.darbarlive.tv.TvStream.setPayload(data);
        main.post(() -> {
            boolean ok = show(data);
            boolean cast = sendToCast(data);
            call.resolve(new JSObject().put("shown", ok || cast).put("cast", cast));
        });
    }

    /** Test hook: start the Chromecast verse video without a Chromecast. Resolves {url}. */
    @PluginMethod
    public void debugTvStream(PluginCall call) {
        String src = call.getString("source");
        new Thread(() -> {
            String u = src == null ? null : com.ramanjitsingh.darbarlive.tv.TvStream.get().start(src);
            call.resolve(new JSObject().put("url", u));
        }).start();
    }

    @PluginMethod
    public void hide(PluginCall call) {
        last = null;
        main.post(() -> {
            if (presentation != null) { presentation.dismiss(); presentation = null; }
            JSObject idle = new JSObject();
            idle.put("mode", "idle"); idle.put("gurmukhi", "ੴ"); idle.put("next", "ਸ੍ਰੀ ਹਰਿਮੰਦਰ ਸਾਹਿਬ");
            sendToCast(idle);
            com.ramanjitsingh.darbarlive.tv.TvStream.setPayload(idle);
            call.resolve();
        });
    }

    // ---- Chromecast: our receiver (docs/cast-receiver) draws the same payload ----
    private static final String CAST_NS = "urn:x-cast:com.ramanjitsingh.darbarlive.gurbani";
    private boolean castListening;

    private CastSession castSession() {
        try {
            if (!GurbaniCastOptionsProvider.hasGurbaniReceiver(getContext())) return null;
            CastContext cc = CastContext.getSharedInstance(getContext());
            if (!castListening) {
                castListening = true;
                // Re-send the current line when the TV connects or reconnects.
                cc.getSessionManager().addSessionManagerListener(new SessionManagerListener<CastSession>() {
                    @Override public void onSessionStarted(CastSession s, String id) { resend(); }
                    @Override public void onSessionResumed(CastSession s, boolean b) { resend(); }
                    @Override public void onSessionStarting(CastSession s) {}
                    @Override public void onSessionStartFailed(CastSession s, int e) {}
                    @Override public void onSessionEnding(CastSession s) {}
                    @Override public void onSessionEnded(CastSession s, int e) {}
                    @Override public void onSessionResuming(CastSession s, String id) {}
                    @Override public void onSessionResumeFailed(CastSession s, int e) {}
                    @Override public void onSessionSuspended(CastSession s, int r) {}
                }, CastSession.class);
            }
            CastSession s = cc.getSessionManager().getCurrentCastSession();
            return s != null && s.isConnected() ? s : null;
        } catch (Throwable t) {
            return null;   // no Play Services / Cast on this phone
        }
    }

    private void resend() {
        JSObject d = last;
        if (d != null) main.postDelayed(() -> sendToCast(d), 1500);   // let the receiver page load
    }

    private boolean sendToCast(JSObject data) {
        CastSession s = castSession();
        if (s == null) return false;
        try { s.sendMessage(CAST_NS, data.toString()); return true; } catch (Throwable t) { return false; }
    }

    private boolean show(JSObject data) {
        Display d = firstDisplay();
        if (d == null) return false;
        if (presentation == null || presentation.getDisplay().getDisplayId() != d.getDisplayId()) {
            if (presentation != null) presentation.dismiss();
            presentation = new GurbaniPresentation(getContext(), d);
            try {
                presentation.show();
            } catch (WindowManager.InvalidDisplayException e) {
                presentation = null;
                return false;
            }
        }
        presentation.render(data);
        return true;
    }

    // ------------------------------------------------------------------ drawing

    static class GurbaniPresentation extends Presentation {
        private LinearLayout column;
        private TextView gurmukhi, translit, en, pa, next, footer, ragi;
        private FrameLayout root;

        GurbaniPresentation(Context ctx, Display display) { super(ctx, display); }

        @Override
        protected void onCreate(Bundle savedInstanceState) {
            super.onCreate(savedInstanceState);
            root = new FrameLayout(getContext());
            root.setBackgroundColor(Color.BLACK);
            column = new LinearLayout(getContext());
            column.setOrientation(LinearLayout.VERTICAL);
            column.setGravity(Gravity.CENTER_HORIZONTAL);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
            root.addView(column, lp);
            gurmukhi = text(Typeface.BOLD);
            translit = text(Typeface.ITALIC);
            en = text(Typeface.NORMAL);
            pa = text(Typeface.NORMAL);
            next = text(Typeface.NORMAL);
            for (TextView t : new TextView[] { gurmukhi, translit, en, pa, next }) column.addView(t);
            footer = text(Typeface.NORMAL);
            ragi = text(Typeface.NORMAL);
            LinearLayout bottom = new LinearLayout(getContext());
            bottom.setOrientation(LinearLayout.VERTICAL);
            bottom.addView(ragi);
            bottom.addView(footer);
            root.addView(bottom, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));
            setContentView(root);
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }

        private TextView text(int style) {
            TextView t = new TextView(getContext());
            t.setGravity(Gravity.CENTER);
            t.setTypeface(Typeface.create(Typeface.DEFAULT, style));
            t.setTextColor(Color.WHITE);
            t.setLineSpacing(0, 1.15f);
            return t;
        }

        void render(JSONObject d) {
            int h = getDisplay().getMode().getPhysicalHeight();
            int w = getDisplay().getMode().getPhysicalWidth();
            float px = Math.min(h, w * 9f / 16f);
            double scale = d.optDouble("fontScale", 1.0);
            int pad = Math.round(w * 0.06f);
            column.setPadding(pad, 0, pad, Math.round(h * 0.08f));
            int accent = parse(d.optString("accent"), Color.parseColor("#FBBF24"));
            int bg = parse(d.optString("background"), Color.BLACK);
            root.setBackgroundColor(bg);

            boolean idle = "idle".equals(d.optString("mode"));
            setSize(gurmukhi, px * (idle ? 0.16f : 0.085f) * scale);
            setSize(translit, px * 0.038f * scale);
            setSize(en, px * 0.04f * scale);
            setSize(pa, px * 0.036f * scale);
            setSize(next, px * 0.035f * scale);
            setSize(footer, px * 0.024f);
            setSize(ragi, px * 0.03f);
            footer.setPadding(0, 0, 0, Math.round(h * 0.03f));
            footer.setTextColor(0x99FFFFFF);
            ragi.setTextColor(accent);
            next.setTextColor(0x66FFFFFF);
            translit.setTextColor(0xCCFFFFFF);
            en.setTextColor(0xE6FFFFFF);
            pa.setTextColor(0xCCFFFFFF);

            SpannableStringBuilder g = new SpannableStringBuilder();
            JSONArray words = d.optJSONArray("words");
            if (words != null) {
                int heavy = parse(d.optString("heavyPause"), 0), light = parse(d.optString("lightPause"), 0);
                for (int i = 0; i < words.length(); i++) {
                    JSONObject wd = words.optJSONObject(i);
                    if (wd == null) continue;
                    if (g.length() > 0 && !d.optBoolean("larivaar")) g.append(' ');
                    int start = g.length();
                    g.append(wd.optString("text"));
                    String p = wd.optString("pause", "");
                    int c = "heavy".equals(p) ? heavy : "light".equals(p) ? light : 0;
                    if (c != 0) g.setSpan(new ForegroundColorSpan(c), start, g.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                }
            } else {
                g.append(d.optString("gurmukhi", ""));
            }
            if (idle) gurmukhi.setTextColor(accent); else gurmukhi.setTextColor(Color.WHITE);

            fade(gurmukhi, g);
            fade(translit, d.optString("translit", ""));
            fade(en, d.optString("en", ""));
            fade(pa, d.optString("pa", ""));
            fade(next, d.optString("next", ""));
            footer.setText(d.optString("footer", ""));
            ragi.setText(d.optString("ragi", ""));
            ragi.setVisibility(ragi.getText().length() > 0 ? View.VISIBLE : View.GONE);
        }

        private static void setSize(TextView t, double px) { t.setTextSize(TypedValue.COMPLEX_UNIT_PX, (float) px); }

        /** Gentle cross-fade: no flashy motion around Gurbani. */
        private static void fade(TextView t, CharSequence s) {
            if (s.toString().contentEquals(t.getText())) return;
            t.setVisibility(s.length() > 0 ? View.VISIBLE : View.GONE);
            t.animate().cancel();
            t.setAlpha(0f);
            t.setText(s);
            t.animate().alpha(1f).setDuration(450).start();
        }

        private static int parse(String c, int fallback) {
            try { return c == null || c.isEmpty() ? fallback : Color.parseColor(c); } catch (IllegalArgumentException e) { return fallback; }
        }
    }
}
