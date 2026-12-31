# сводка probe_stall: одна строка JSON на прогон (вход — вывод probe_stall)
import sys, json
t = sys.stdin.read()
d = json.loads(t[t.index('{'):t.index('--- console')])
print(json.dumps({
  'drop': d['droppedFrames'], 'rafMax': d['rafGapMax'],
  'sw_p50': d['switchMs']['p50'], 'sw_p95': d['switchMs']['p95'], 'sw_max': d['switchMs']['max'], 'sw_n': d['switchMs']['n'],
  'sw_over100': d['switchOver100'],
  'load_p50': d['loadMs']['p50'], 'load_p95': d['loadMs']['p95'],
  'netLoads': d['networkLoads'], 'loopsMax': d['prefetchLoopsMax'], 'inflMax': d['inflightMax'],
  'miss': d['missCounter'], 'longtasks': d['longtasks'], 'fallbacks': d['fallbacks'],
}))
