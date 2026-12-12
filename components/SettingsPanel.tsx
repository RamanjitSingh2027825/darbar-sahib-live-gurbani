import React from 'react';
import { X, Wifi, Signal, Cast, AudioLines, Radio, Mic, MonitorPlay, Server } from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';
import { useSettings, StreamQuality, RecognitionEngine, DisplaySettings, DEFAULT_DISPLAY } from '../services/settings';
import { ENGINE_INFO } from '../services/recognition';
import { LIVE_STREAMS, resolveLiveQuality } from '../services/streams';

interface Props { onClose: () => void; onCast?: () => void; }

const QUALITIES: { id: StreamQuality; label: string; hint: string }[] = [
  { id: 'auto', label: 'Automatic', hint: 'Chooses based on your connection' },
  { id: 'high', label: LIVE_STREAMS.high.label, hint: '≈ 58 MB per hour' },
  { id: 'standard', label: LIVE_STREAMS.standard.label, hint: '≈ 18 MB per hour' },
  { id: 'low', label: LIVE_STREAMS.low.label, hint: '≈ 11 MB per hour' },
];

const SettingsPanel: React.FC<Props> = ({ onClose, onCast }) => {
  const { theme } = useTheme();
  const [s, update] = useSettings();
  const setDisplay = (p: Partial<DisplaySettings>) => update({ display: { ...s.display, ...p } });
  const Dot: React.FC<{ on: boolean }> = ({ on }) => (
    <span className={`w-4 h-4 rounded-full border-2 shrink-0 ${on ? `${theme.colors.accentBg} border-transparent` : theme.colors.cardBorder}`} />
  );
  const Toggle: React.FC<{ label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }> = ({ label, hint, on, onChange }) => (
    <button onClick={() => onChange(!on)} className={row} role="switch" aria-checked={on}>
      <div className="flex-1">
        <p className={`text-sm font-medium ${theme.colors.textMain}`}>{label}</p>
        {hint && <p className={`text-[11px] ${theme.colors.textSub}`}>{hint}</p>}
      </div>
      <span className={`w-11 h-6 rounded-full p-0.5 shrink-0 transition-colors ${on ? theme.colors.accentBg : theme.colors.sliderTrack}`}>
        <span className={`block w-5 h-5 rounded-full bg-white transition-transform ${on ? 'translate-x-5' : ''}`} />
      </span>
    </button>
  );
  const row = `w-full flex items-center justify-between gap-3 p-3 rounded-xl border text-left ${theme.colors.cardBg} ${theme.colors.cardBorder}`;

  return (
    <div className={`absolute inset-0 z-50 flex flex-col animate-in fade-in ${theme.colors.appBg}`}>
      <div className={`p-4 border-b flex items-center justify-between ${theme.colors.cardBg} ${theme.colors.cardBorder}`}>
        <h2 className={`text-lg font-bold ${theme.colors.textMain}`}>Settings</h2>
        <button onClick={onClose} className={`p-2 rounded-full ${theme.colors.iconBg} ${theme.colors.textSub}`} aria-label="Close"><X className="w-5 h-5" /></button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-6">
        <section className="space-y-2">
          <h3 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-2 ${theme.colors.textSub}`}><Signal className="w-4 h-4" /> Live stream quality</h3>
          {QUALITIES.map((q) => (
            <button key={q.id} onClick={() => update({ streamQuality: q.id })} className={row} disabled={s.lowDataMode}>
              <div>
                <p className={`text-sm font-medium ${theme.colors.textMain}`}>{q.label}</p>
                <p className={`text-[11px] ${theme.colors.textSub}`}>{q.id === 'auto' ? `${q.hint} · now ${LIVE_STREAMS[resolveLiveQuality()].kbps} kbps` : q.hint}</p>
              </div>
              <span className={`w-4 h-4 rounded-full border-2 ${s.streamQuality === q.id && !s.lowDataMode ? `${theme.colors.accentBg} border-transparent` : theme.colors.cardBorder}`} />
            </button>
          ))}
        </section>

        <section className="space-y-2">
          <h3 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-2 ${theme.colors.textSub}`}><Wifi className="w-4 h-4" /> Data saving</h3>
          <button onClick={() => update({ lowDataMode: !s.lowDataMode })} className={row} role="switch" aria-checked={s.lowDataMode}>
            <div>
              <p className={`text-sm font-medium ${theme.colors.textMain}`}>Low data mode</p>
              <p className={`text-[11px] ${theme.colors.textSub}`}>24 kbps live stream, no background images or slideshow downloads</p>
            </div>
            <span className={`w-11 h-6 rounded-full p-0.5 transition-colors ${s.lowDataMode ? theme.colors.accentBg : theme.colors.sliderTrack}`}>
              <span className={`block w-5 h-5 rounded-full bg-white transition-transform ${s.lowDataMode ? 'translate-x-5' : ''}`} />
            </span>
          </button>
        </section>

        {/* ---------------- Shabad recognition ---------------- */}
        <section className="space-y-2">
          <h3 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-2 ${theme.colors.textSub}`}><AudioLines className="w-4 h-4" /> Shabad recognition</h3>
          <p className={`text-[11px] px-1 ${theme.colors.textSub}`}>Listen to</p>
          {([
            { id: 'live', icon: Radio, label: 'Live kirtan automatically', hint: `Listens to the live stream for ${s.listenSeconds}s (more if unsure). Nothing to do.` },
            { id: 'mic', icon: Mic, label: 'Me reciting', hint: 'Speak or sing a line into the phone when searching.' },
          ] as const).map((o) => (
            <button key={o.id} onClick={() => update({ recognitionSource: o.id })} className={row}>
              <o.icon className={`w-5 h-5 shrink-0 ${theme.colors.accent}`} />
              <div className="flex-1">
                <p className={`text-sm font-medium ${theme.colors.textMain}`}>{o.label}{o.id === 'live' ? ' (default)' : ''}</p>
                <p className={`text-[11px] ${theme.colors.textSub}`}>{o.hint}</p>
              </div>
              <Dot on={s.recognitionSource === o.id} />
            </button>
          ))}

          <p className={`text-[11px] px-1 pt-2 ${theme.colors.textSub}`}>Recognition engine</p>
          {(Object.keys(ENGINE_INFO) as RecognitionEngine[]).map((id) => (
            <button key={id} onClick={() => update({ recognitionEngine: id })} className={row}>
              <span className={`w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${s.recognitionEngine === id ? `${theme.colors.accentBg} text-white` : `${theme.colors.iconBg} ${theme.colors.textSub}`}`}>{ENGINE_INFO[id].short}</span>
              <div className="flex-1">
                <p className={`text-sm font-medium ${theme.colors.textMain}`}>{ENGINE_INFO[id].label}{id === 'android' ? ' (default)' : ''}</p>
                <p className={`text-[11px] ${theme.colors.textSub}`}>{ENGINE_INFO[id].hint}</p>
              </div>
              <Dot on={s.recognitionEngine === id} />
            </button>
          ))}

          {s.recognitionEngine === 'whisper-device' && (
            <div className={`${row} flex-col items-stretch`}>
              <p className={`text-xs font-medium ${theme.colors.textMain}`}>Whisper model</p>
              <div className="flex gap-2 flex-wrap">
                {[
                  { id: 'onnx-community/whisper-tiny', label: 'Tiny · 40 MB' },
                  { id: 'onnx-community/whisper-base', label: 'Base · 80 MB' },
                  { id: 'onnx-community/whisper-small', label: 'Small · 250 MB' },
                ].map((m) => (
                  <button key={m.id} onClick={() => update({ whisperDeviceModel: m.id })}
                    className={`px-3 py-1.5 rounded-full text-xs ${s.whisperDeviceModel === m.id ? `${theme.colors.accentBg} text-white` : `${theme.colors.iconBg} ${theme.colors.textSub}`}`}>{m.label}</button>
                ))}
              </div>
              <p className={`text-[11px] ${theme.colors.textSub}`}>Downloaded once on Wi-Fi, then works offline. Bigger is more accurate and slower.</p>
            </div>
          )}

          {s.recognitionEngine === 'whisper-server' && (
            <div className={`${row} flex-col items-stretch`}>
              <p className={`text-xs font-medium flex items-center gap-1.5 ${theme.colors.textMain}`}><Server className="w-4 h-4" /> Your Whisper server</p>
              <input value={s.whisperServerUrl} onChange={(e) => update({ whisperServerUrl: e.target.value })} placeholder="https://your-name-darbar.hf.space/transcribe"
                className={`w-full border rounded-lg px-3 py-2 bg-transparent text-sm outline-none ${theme.colors.textMain} ${theme.colors.cardBorder}`} inputMode="url" autoCapitalize="off" autoCorrect="off" />
              <input value={s.whisperServerKey} onChange={(e) => update({ whisperServerKey: e.target.value })} placeholder="API key (optional)" type="password"
                className={`w-full border rounded-lg px-3 py-2 bg-transparent text-sm outline-none ${theme.colors.textMain} ${theme.colors.cardBorder}`} autoCapitalize="off" />
              <input value={s.whisperServerModel} onChange={(e) => update({ whisperServerModel: e.target.value })} placeholder="Model (OpenAI-compatible services)"
                className={`w-full border rounded-lg px-3 py-2 bg-transparent text-sm outline-none ${theme.colors.textMain} ${theme.colors.cardBorder}`} autoCapitalize="off" autoCorrect="off" />
              <p className={`text-[11px] ${theme.colors.textSub}`}>Works with the server in this app's repo (server/README.md) or any OpenAI-compatible transcription endpoint. Must be https.</p>
            </div>
          )}

          <p className={`text-[11px] px-1 pt-2 ${theme.colors.textSub}`}>Listening time per try (at least 15 s)</p>
          <div className="flex gap-2 px-1">
            {[15, 20, 30].map((n) => (
              <button key={n} onClick={() => update({ listenSeconds: n })}
                className={`px-4 py-1.5 rounded-full text-xs ${s.listenSeconds === n ? `${theme.colors.accentBg} text-white` : `${theme.colors.iconBg} ${theme.colors.textSub}`}`}>{n}s</button>
            ))}
          </div>
          <Toggle label="Keep following on the TV screen" hint="While the TV / projector view is open on live, keep listening and move to the line being sung." on={s.autoFollow} onChange={(v) => update({ autoFollow: v })} />
        </section>

        {/* ---------------- Gurbani display ---------------- */}
        <section className="space-y-2">
          <h3 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-2 ${theme.colors.textSub}`}><MonitorPlay className="w-4 h-4" /> Gurbani on TV & projector</h3>
          <p className={`text-[11px] px-1 ${theme.colors.textSub}`}>Gurmukhi is always shown, largest, exactly as written. Choose what appears with it:</p>
          {([
            ['transliteration', 'English transliteration', 'For sangat who cannot read Gurmukhi'],
            ['translationEn', 'English translation', 'Dr. Sant Singh Khalsa'],
            ['teekaPa', 'Punjabi teeka', 'Prof. Sahib Singh · long, best for reading'],
            ['nextLine', 'Next line preview', 'Small and faded, helps the sangat follow'],
            ['vishraam', 'Vishraam (pause) colours', 'Where to pause while reading'],
            ['larivaar', 'Larivaar', 'Words joined, as in the saroop'],
            ['sourceInfo', 'Source, Ang, raag & writer', 'Small footer'],
            ['ragiInfo', 'Ragi on duty & Live', 'Small footer, live only'],
            ['chromecastVerses', 'Show Gurbani on Chromecast', 'Casts live kirtan as a video with the verses · TV runs ~8 s behind · same Wi-Fi'],
          ] as [keyof DisplaySettings, string, string][]).map(([k, label, hint]) => (
            <Toggle key={k} label={label} hint={hint} on={!!s.display[k]} onChange={(v) => setDisplay({ [k]: v } as Partial<DisplaySettings>)} />
          ))}

          <p className={`text-[11px] px-1 pt-2 ${theme.colors.textSub}`}>Background</p>
          <div className="flex gap-2 px-1">
            {([['black', 'Black (projectors)'], ['deep-blue', 'Deep blue'], ['theme', 'App theme']] as const).map(([id, label]) => (
              <button key={id} onClick={() => setDisplay({ background: id })}
                className={`px-3 py-1.5 rounded-full text-xs ${s.display.background === id ? `${theme.colors.accentBg} text-white` : `${theme.colors.iconBg} ${theme.colors.textSub}`}`}>{label}</button>
            ))}
          </div>

          <p className={`text-[11px] px-1 pt-2 ${theme.colors.textSub}`}>Text size</p>
          <div className="flex gap-2 px-1">
            {[0.85, 1, 1.15, 1.3].map((v, i) => (
              <button key={v} onClick={() => setDisplay({ fontScale: v })}
                className={`px-3 py-1.5 rounded-full text-xs ${s.display.fontScale === v ? `${theme.colors.accentBg} text-white` : `${theme.colors.iconBg} ${theme.colors.textSub}`}`}>{['S', 'M', 'L', 'XL'][i]}</button>
            ))}
          </div>

          <p className={`text-[11px] px-1 pt-2 ${theme.colors.textSub}`}>Show a recognised shabad on the TV only when</p>
          <div className="flex gap-2 px-1 flex-wrap">
            {([[0.8, 'Very sure'], [0.7, 'Sure (default)'], [0.5, 'Fairly sure']] as const).map(([v, label]) => (
              <button key={v} onClick={() => setDisplay({ minConfidence: v })}
                className={`px-3 py-1.5 rounded-full text-xs ${s.display.minConfidence === v ? `${theme.colors.accentBg} text-white` : `${theme.colors.iconBg} ${theme.colors.textSub}`}`}>{label}</button>
            ))}
          </div>
          <p className={`text-[11px] px-1 ${theme.colors.textSub}`}>Until then the screen shows ੴ and Sri Harmandir Sahib, never a guess.</p>
          <button onClick={() => update({ display: DEFAULT_DISPLAY })} className={`text-xs underline px-1 ${theme.colors.textSub}`}>Reset display options</button>
        </section>

        {onCast && (
          <section className="space-y-2">
            <h3 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-2 ${theme.colors.textSub}`}><Cast className="w-4 h-4" /> TV & speakers</h3>
            <button onClick={onCast} className={row}>
              <div>
                <p className={`text-sm font-medium ${theme.colors.textMain}`}>Cast to TV or speaker</p>
                <p className={`text-[11px] ${theme.colors.textSub}`}>Chromecast, Google TV, Android TV and smart TVs with Chromecast built-in</p>
              </div>
            </button>
          </section>
        )}
      </div>
    </div>
  );
};

export default SettingsPanel;
