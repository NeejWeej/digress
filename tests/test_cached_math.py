"""Exercise the same early click with KaTeX already loaded at startup."""
import asyncio
from common import cached_math_page
from test_slow_runtime import ask_before_ready

asyncio.run(ask_before_ready(cached_math_page(), 'cached_math.png'))
