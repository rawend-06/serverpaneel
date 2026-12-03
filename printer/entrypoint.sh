#!/bin/sh
# Start CUPS. Bestond er al een wachtrij (opgeslagen in /spool/queue.env), dan wordt die na een
# herstart of update van deze container vanzelf opnieuw aangemaakt.
mkdir -p /run/cups /spool/docs
cupsd -f &
pid=$!
trap 'kill -TERM $pid 2>/dev/null' TERM INT
for i in $(seq 1 30); do lpstat -r >/dev/null 2>&1 && break; sleep 1; done
if [ -f /spool/queue.env ]; then
  . /spool/queue.env
  if [ -n "${Q:-}" ] && ! lpstat -p "$Q" >/dev/null 2>&1; then
    echo "Wachtrij $Q opnieuw aanmaken ($DRIVER voor $IP)"
    /usr/local/bin/rp-setup "$Q" "$IP" "${P:-/ipp/print}" "$DRIVER" ps pcl || true
  fi
fi
wait $pid
