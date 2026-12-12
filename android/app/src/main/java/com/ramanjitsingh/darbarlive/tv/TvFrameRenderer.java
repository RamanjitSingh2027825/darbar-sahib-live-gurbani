package com.ramanjitsingh.darbarlive.tv;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.text.Layout;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.text.style.ForegroundColorSpan;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Paints the Gurbani stage (same rules as the TV view in the app) into video
 * frames: Gurmukhi largest, then transliteration, translations and next line;
 * source and ragi in the footer. Line changes cross-fade.
 */
final class TvFrameRenderer {
    static final int W = 1280, H = 720;
    private static final long FADE_MS = 300;

    private Bitmap current, previous;
    private long changedAt;
    private String lastKey = "";
    private final Paint blit = new Paint(Paint.FILTER_BITMAP_FLAG);
    /** Set when the line changes so the encoder starts a fresh fragment at once. */
    volatile boolean changed;

    TvFrameRenderer() { current = paint(idle()); }

    static JSONObject idle() {
        JSONObject o = new JSONObject();
        try { o.put("mode", "idle"); o.put("gurmukhi", "ੴ"); o.put("next", "ਸ੍ਰੀ ਹਰਿਮੰਦਰ ਸਾਹਿਬ"); } catch (Exception ignored) {}
        return o;
    }

    synchronized void setPayload(JSONObject d) {
        String key = d.toString();
        if (key.equals(lastKey)) return;
        lastKey = key;
        Bitmap next = paint(d);
        previous = current;
        current = next;
        changedAt = System.currentTimeMillis();
        changed = true;
    }

    /** Draws one video frame. */
    synchronized void draw(Canvas c) {
        long t = System.currentTimeMillis() - changedAt;
        if (previous != null && t < FADE_MS) {
            float a = t / (float) FADE_MS;
            c.drawColor(Color.BLACK);
            blit.setAlpha(Math.round(255 * (1 - a)));
            c.drawBitmap(previous, 0, 0, blit);
            blit.setAlpha(Math.round(255 * a));
            c.drawBitmap(current, 0, 0, blit);
        } else {
            previous = null;
            blit.setAlpha(255);
            c.drawBitmap(current, 0, 0, blit);
        }
    }

    private Bitmap paint(JSONObject d) {
        Bitmap b = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        int bg = parse(d.optString("background"), Color.BLACK);
        int accent = parse(d.optString("accent"), Color.parseColor("#FBBF24"));
        c.drawColor(bg);
        float scale = (float) d.optDouble("fontScale", 1.0);
        boolean idle = !"shabad".equals(d.optString("mode"));
        int textW = Math.round(W * 0.86f);

        // Gurmukhi with vishraam colours.
        SpannableStringBuilder g = new SpannableStringBuilder();
        JSONArray words = d.optJSONArray("words");
        if (words != null) {
            int heavy = parse(d.optString("heavyPause"), 0), light = parse(d.optString("lightPause"), 0);
            for (int i = 0; i < words.length(); i++) {
                JSONObject w = words.optJSONObject(i);
                if (w == null) continue;
                if (g.length() > 0 && !d.optBoolean("larivaar")) g.append(' ');
                int s = g.length();
                g.append(w.optString("text"));
                String p = w.optString("pause", "");
                int col = "heavy".equals(p) ? heavy : "light".equals(p) ? light : 0;
                if (col != 0) g.setSpan(new ForegroundColorSpan(col), s, g.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
        } else g.append(d.optString("gurmukhi", "ੴ"));

        List<StaticLayout> blocks = new ArrayList<>();
        List<Float> gaps = new ArrayList<>();
        add(blocks, gaps, g, idle ? H * 0.20f * scale : H * 0.074f * scale, idle ? accent : Color.WHITE, Typeface.BOLD, textW, 1.3f, 0);
        add(blocks, gaps, d.optString("translit"), H * 0.036f * scale, 0xFFA8A29E, Typeface.ITALIC, Math.round(W * 0.8f), 1.2f, H * 0.03f);
        add(blocks, gaps, d.optString("en"), H * 0.039f * scale, 0xFFE7E5E4, Typeface.NORMAL, Math.round(W * 0.78f), 1.3f, H * 0.03f);
        add(blocks, gaps, d.optString("pa"), H * 0.035f * scale, 0xFFD6D3D1, Typeface.NORMAL, Math.round(W * 0.78f), 1.4f, H * 0.03f);
        add(blocks, gaps, d.optString("next"), H * 0.032f * scale, 0xFF78716C, Typeface.NORMAL, textW, 1.2f, H * 0.05f);

        float total = 0;
        for (int i = 0; i < blocks.size(); i++) total += blocks.get(i).getHeight() + gaps.get(i);
        float area = H * 0.86f;                       // leave room for the footer
        float y = Math.max(H * 0.05f, (area - total) / 2f);
        for (int i = 0; i < blocks.size(); i++) {
            y += gaps.get(i);
            StaticLayout l = blocks.get(i);
            if (y + l.getHeight() > area + H * 0.06f) break;   // never overflow into the footer
            c.save();
            c.translate((W - l.getWidth()) / 2f, y);
            l.draw(c);
            c.restore();
            y += l.getHeight();
        }

        // Footer: source on the left, ragi on the right.
        TextPaint fp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        fp.setTextSize(H * 0.026f);
        float fy = H * 0.95f;
        String footer = d.optString("footer", "");
        if (!footer.isEmpty()) {
            fp.setColor(0xFF78716C);
            c.drawText(ellipsize(footer, fp, W * 0.5f), W * 0.05f, fy, fp);
        }
        String ragi = d.optString("ragi", "");
        if (!ragi.isEmpty()) {
            String r = ellipsize(ragi, fp, W * 0.4f);
            fp.setColor(0xFFA8A29E);
            float rw = fp.measureText(r);
            c.drawText(r, W * 0.95f - rw, fy, fp);
            fp.setColor(accent);
            c.drawCircle(W * 0.95f - rw - H * 0.022f, fy - H * 0.009f, H * 0.007f, fp);
        }
        return b;
    }

    private static void add(List<StaticLayout> blocks, List<Float> gaps, CharSequence text, float size, int color,
                            int style, int width, float spacing, float gap) {
        if (text == null || text.length() == 0) return;
        TextPaint p = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        p.setTextSize(size);
        p.setColor(color);
        p.setTypeface(Typeface.create(Typeface.DEFAULT, style));
        StaticLayout l = StaticLayout.Builder.obtain(text, 0, text.length(), p, width)
                .setAlignment(Layout.Alignment.ALIGN_CENTER)
                .setLineSpacing(0, spacing)
                .setMaxLines(4)
                .setEllipsize(android.text.TextUtils.TruncateAt.END)
                .build();
        blocks.add(l);
        gaps.add(blocks.size() == 1 ? 0f : gap);
    }

    private static String ellipsize(String s, TextPaint p, float max) {
        return android.text.TextUtils.ellipsize(s, p, max, android.text.TextUtils.TruncateAt.END).toString();
    }

    private static int parse(String c, int fallback) {
        try { return c == null || c.isEmpty() ? fallback : Color.parseColor(c); } catch (IllegalArgumentException e) { return fallback; }
    }
}
