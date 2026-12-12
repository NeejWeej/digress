"""Every job must agree on the partition, including when files change."""
from pathlib import Path

from sharding import ci_weights, split_tests


names = sorted(p.name for p in Path(__file__).parent.glob('test_*.py'))
for browser, count in [('chromium', 6), ('webkit', 7)]:
    weights = ci_weights(browser)
    # A new file without a timing must run too; removed files must stay gone.
    files = names + ['test_new_file.py']
    weights['test_removed_file.py'] = 99
    groups = split_tests(files, count, weights)
    assert sorted(name for group in groups for name in group) == sorted(files)
    assert groups == split_tests(reversed(files), count, weights)
    assert all(groups)

assert split_tests(names, 4) == [names[i::4] for i in range(4)]
assert split_tests(['a', 'b', 'c'], 4, {}) == [['a'], ['b'], ['c'], []]
costs = dict(a=9, b=6, c=4, d=3, e=2)
assert split_tests(costs, 2, costs) == [['a', 'd'], ['b', 'c', 'e']]
print('ok   stable, complete browser shards, longest first, and alphabetical fallback')
