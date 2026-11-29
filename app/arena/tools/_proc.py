"""A child in its own process group (POSIX) or Job Object (Windows), killed as a group. One code path for Linux, macOS and
Windows; the OS differences sit in this file only."""
from __future__ import annotations

import ctypes
import os
import signal
import subprocess
import sys
import time
from ctypes import wintypes

WIN = sys.platform == "win32"

JOB_KILL_ON_CLOSE = 0x2000
JOB_EXTENDED_LIMIT_INFO = 9


class _BasicLimits(ctypes.Structure):
    # DWORD is 32 bits on Windows; ctypes' wintypes.DWORD is c_ulong, 64 bits off Windows, so the layout names c_uint32
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", ctypes.c_uint32), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", ctypes.c_uint32),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", ctypes.c_uint32), ("SchedulingClass", ctypes.c_uint32)]


class _ExtendedLimits(ctypes.Structure):
    _fields_ = [("Basic", _BasicLimits), ("IoCounters", ctypes.c_uint64 * 6), ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t), ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t)]


_JOBS: dict[int, int] = {}  # Windows: leader pid -> its Job Object handle


def _k32():
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype = wintypes.HANDLE
    k.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    k.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    k.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    k.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    return k


def _job_for(p: subprocess.Popen) -> None:
    k = _k32()
    job = k.CreateJobObjectW(None, None)
    info = _ExtendedLimits()
    info.Basic.LimitFlags = JOB_KILL_ON_CLOSE
    if (not job or not k.SetInformationJobObject(job, JOB_EXTENDED_LIMIT_INFO, ctypes.byref(info), ctypes.sizeof(info))
            or not k.AssignProcessToJobObject(job, int(p._handle))):
        raise ctypes.WinError(ctypes.get_last_error())
    _JOBS[p.pid] = job


def spawn_group(argv: list[str], **kw) -> subprocess.Popen:
    """Start argv as the leader of a new process group (POSIX session) or of a Job Object that dies with its last handle
    (Windows)."""
    if WIN:
        p = subprocess.Popen(argv, **kw)
        _job_for(p)
        return p
    return subprocess.Popen(argv, start_new_session=True, **kw)


def kill_group(p: subprocess.Popen, grace_s: float = 0.5) -> None:
    """End p and every descendant. POSIX: TERM the group, give it grace_s, KILL the group, and only then reap the leader, so the
    group id cannot be recycled before the signals land. Windows: terminate the job and close it."""
    if WIN:
        if job := _JOBS.pop(p.pid, None):
            k = _k32()
            terminated = k.TerminateJobObject(job, 1)
            k.CloseHandle(job)
            if not terminated:
                raise ctypes.WinError(ctypes.get_last_error())
    else:
        for sig in (signal.SIGTERM, signal.SIGKILL):
            # no such group: ESRCH; a group left only with zombies: EPERM on macOS. Both mean nothing is left to signal.
            try:
                os.killpg(p.pid, sig)
            except (ProcessLookupError, PermissionError):
                break
            if sig == signal.SIGTERM:
                time.sleep(grace_s)
    p.wait()
