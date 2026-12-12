"""One socket-activated publication. Return only a receipt, never evidence."""
from datetime import datetime, timedelta, timezone
import fcntl
import json
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile

from .triage_case import collect_case
from .triage_sources import HostSources, format_utc

ROOT = Path('/var/lib/host-triage')
REPO = Path(__file__).resolve().parents[1]
REQUEST = re.compile(rb'(lab-a|bj-centos79) (IR-OD-[0-9a-f]{24})\n')


def parse_request(line):
    match = REQUEST.fullmatch(line)
    if not match:
        raise ValueError('invalid publication request')
    return tuple(part.decode('ascii') for part in match.groups())


def build_spec(host, case_id, now):
    return {
        'host_id': host, 'case_id': case_id,
        'window': {'start': format_utc(now - timedelta(hours=24)), 'end': format_utc(now)},
        'clue': {'type': 'other', 'source': 'operator', 'summary': '操作员发起独立主机调查'},
    }


def publish(host, case_id):
    # Only a fresh publication is allowed. The guest cannot set a command, path,
    # account list or time range. Serialize per host, including the BJ pull timer.
    with (ROOT / f'.publish-{host}.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        case_dir = ROOT / 'cases' / host / case_id
        if case_dir.exists():
            raise ValueError('existing case')
        now = datetime.now(timezone.utc).replace(microsecond=0)
        spec = build_spec(host, case_id, now)
        if host == 'lab-a':
            collect_case(spec=spec, root=str(ROOT), sources=HostSources(),
                         schema_dir=str(REPO / 'schemas'), allowed_hosts=['lab-a'], now=format_utc(now))
        elif host == 'bj-centos79':
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8') as handle:
                json.dump(spec, handle)
                handle.flush()
                subprocess.run(['/bin/bash', str(REPO / 'deploy/bj-publish-case.sh'), handle.name],
                               check=True, timeout=45, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            raise ValueError('unknown host')
        if not (case_dir / 'case.json').is_file():
            raise RuntimeError('publication incomplete')


def main():
    try:
        signal.alarm(4)
        request = parse_request(sys.stdin.buffer.readline(80))
        signal.alarm(0)
        publish(*request)
    except Exception as error:
        print('publication failed', type(error).__name__, file=sys.stderr)
        print('ERR', flush=True)
        return 1
    print('OK', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
