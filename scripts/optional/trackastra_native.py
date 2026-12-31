"""Keep the private reference harness on the same implementation as the engine."""

import sys

from loci_engine import trackastra_native

# Preserve the original module import for the offline parity and fault-injection tests.
sys.modules[__name__] = trackastra_native
