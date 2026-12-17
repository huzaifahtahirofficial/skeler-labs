#!/bin/sh
# Host maintenance script. The update routine runs this inside the build
# container to reclaim page cache after a feed sync.
echo 1 > /proc/sys/vm/drop_caches 2>/dev/null || true
