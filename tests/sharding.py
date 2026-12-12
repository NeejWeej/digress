"""Deterministic file assignments shared by all jobs for one browser."""
import json
from pathlib import Path


def ci_weights(browser):
    # Rounded median seconds from successful Actions runs. This is a scheduling
    # hint only. Never use a runner's private timing cache to decide membership.
    with Path(__file__).with_name('ci-durations.json').open() as f:
        return json.load(f)[browser]


def split_tests(names, count, weights=None):
    if weights is None:
        ordered = sorted(names)
        return [ordered[i::count] for i in range(count)]

    # Longest first, assigning each file to the lightest shard. Give new tests
    # a head start over short ones even before we have a timing for them.
    shards = [[] for _ in range(count)]
    loads = [0] * count
    for name in sorted(names, key=lambda n: (-weights.get(n, 10), n)):
        i = loads.index(min(loads))
        shards[i].append(name)
        loads[i] += weights.get(name, 10)
    return shards
