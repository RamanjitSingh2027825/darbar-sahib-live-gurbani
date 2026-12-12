#!/usr/bin/env python3
"""
Builds the offline Gurbani bundle in public/gurbani/ from the Shabad OS database.

    npm pack @shabados/database && tar xzf shabados-database-*.tgz
    python3 scripts/build-gurbani.py package/dist/master.sqlite

Shabad OS: code MIT, Gurbani texts public domain (https://github.com/shabados/database).
The text is copied exactly as published; nothing is altered.

Output (all line-aligned, one line of Gurbani per text line):
  meta.json      sources, authors, sections and shabads
  gurmukhi.txt   Gurmukhi with Shabad OS vishraam marks ( . ; , )
  en/N.txt       English translation, 2000 lines per chunk
  pa/N.txt       Punjabi teeka (Prof Sahib Singh for SGGS, otherwise best available), chunked
  ang.txt        Ang / page number per line (blank when the source has none)
"""
import json, os, sqlite3, sys

DB = sys.argv[1] if len(sys.argv) > 1 else 'master.sqlite'
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'gurbani')
SKIP_SOURCES = {'SRBL'}
EN_PREF = ['DSSK', 'SBMS', 'DSKO', 'JVBG', 'KEGP', 'SSPK', 'SOTK', 'SRME']
PA_PREF = ['PSST', 'SBMS', 'RSJD', 'VBGS', 'GSNL', 'SSSK', 'NKFT']

c = sqlite3.connect(DB)
os.makedirs(OUT, exist_ok=True)

ORDER = ['SGGS', 'VBGJ', 'KSBG', 'GZNL', 'GJNL', 'JBNL', 'ZNNL', 'SDGR', 'ARDS']
src_order = {sid: i for i, sid in enumerate(ORDER)}
sources = {sid: {**json.loads(name), 'en': json.loads(tr or '{}').get('en')}
           for sid, name, tr in c.execute('select id, name, translation from sources')}
authors = {aid: json.loads(name) for aid, name in c.execute('select id, name from authors')}
sections = {sid: {'name': json.loads(name).get('Latn'), 'src': src}
            for sid, src, name in c.execute('select id, source_id, name from sections')}

rows = c.execute('''
  select l.id, g.id, g.author_id, s.id, s.source_id
  from lines l join line_groups g on g.id = l.line_group_id join sections s on s.id = g.section_id
  order by s.source_id, s.source_order, g.section_order, l.line_group_order''').fetchall()
rows = [r for r in rows if r[4] not in SKIP_SOURCES]
rows.sort(key=lambda r: src_order.get(r[4], 99))  # stable: keeps section/shabad order

data = {}
for line_id, asset, typ, text, add in c.execute(
        "select line_id, asset_id, type, data, additional from asset_lines where type in ('primary','translation')"):
    d = data.setdefault(line_id, {})
    if typ == 'primary':
        page = json.loads(add or '{}').get('page')
        d['g'] = text
        d['ang'] = page
    else:
        lang = json.loads(add or '{}').get('language')
        if lang in ('en', 'pa'):
            d.setdefault(lang, {})[asset] = text

def pick(d, lang, prefs):
    opts = d.get(lang) or {}
    for p in prefs:
        if opts.get(p):
            return opts[p]
    return next(iter(opts.values()), '')

clean = lambda s: (s or '').replace('\n', ' ').replace('\r', ' ').strip()

g_out, en_out, pa_out, ang_out = [], [], [], []
shabads, sec_ids, auth_ids = [], [], []
sec_idx, auth_idx = {}, {}
cur = None
for line_id, group, author, section, source in rows:
    d = data.get(line_id, {})
    if not d.get('g'):
        continue
    if group != cur:
        cur = group
        if section not in sec_idx:
            sec_idx[section] = len(sec_ids); sec_ids.append(section)
        if author not in auth_idx:
            auth_idx[author] = len(auth_ids); auth_ids.append(author)
        shabads.append([group, sec_idx[section], auth_idx[author], len(g_out), 0])
    shabads[-1][4] += 1
    g_out.append(clean(d['g']))
    en_out.append(clean(pick(d, 'en', EN_PREF)))
    pa_out.append(clean(pick(d, 'pa', PA_PREF)))
    ang_out.append(str(d.get('ang') or ''))

meta = {
    'version': 1,
    'chunk': 2000,
    'credit': 'Shabad OS Database (github.com/shabados/database)',
    'sources': {k: v for k, v in sources.items() if k not in SKIP_SOURCES},
    'sections': [dict(sections[s], id=s) for s in sec_ids],
    'authors': [dict(authors.get(a) or {}, id=a) for a in auth_ids],
    'shabads': shabads,  # [id, sectionIdx, authorIdx, firstLine, lineCount]
}
with open(os.path.join(OUT, 'meta.json'), 'w', encoding='utf-8') as f:
    json.dump(meta, f, ensure_ascii=False, separators=(',', ':'))
for name, arr in (('gurmukhi', g_out), ('ang', ang_out)):
    with open(os.path.join(OUT, f'{name}.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(arr))
# Translations are only read for the shabad on screen: chunk them so a lookup loads ~1 MB.
CHUNK = 2000
for name, arr in (('en', en_out), ('pa', pa_out)):
    os.makedirs(os.path.join(OUT, name), exist_ok=True)
    for i in range(0, len(arr), CHUNK):
        with open(os.path.join(OUT, name, f'{i // CHUNK}.txt'), 'w', encoding='utf-8') as f:
            f.write('\n'.join(arr[i:i + CHUNK]))
print(f'{len(g_out)} lines, {len(shabads)} shabads ->', os.path.abspath(OUT))
