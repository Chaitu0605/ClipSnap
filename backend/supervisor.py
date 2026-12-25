"""
Silent background supervisor for the ClipSnap FastAPI backend on 127.0.0.1:8766.
Launched via pythonw.exe by Windows Task Scheduler ("ClipSnap Backend").
"""

import logging
import logging.handlers
import os
import subprocess
import sys
import time
import urllib.request

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
LOG_DIR = os.path.join(BACKEND_DIR, "logs")
LOG_FILE = os.path.join(LOG_DIR, "clipsnap.log")
PID_FILE = os.path.join(LOG_DIR, "backend.pid")
SUP_PID_FILE = os.path.join(LOG_DIR, "supervisor.pid")
STOP_FLAG = os.path.join(LOG_DIR, "stop.flag")
LOCK_FILE = os.path.join(LOG_DIR, "supervisor.lock")

HOST = "127.0.0.1"
PORT = 8766
HEALTH_URL = f"http://{HOST}:{PORT}/health"
MAX_RETRIES = 5
RETRY_DELAYS = [5, 10, 15, 20, 30]

os.makedirs(LOG_DIR, exist_ok=True)


def get_logger():
    log = logging.getLogger("clipsnap.supervisor")
    log.setLevel(logging.INFO)
    if not log.handlers:
        h = logging.handlers.RotatingFileHandler(LOG_FILE, maxBytes=2 * 1024 * 1024, backupCount=5, encoding="utf-8")
        h.setFormatter(logging.Formatter("[%(asctime)s] [%(levelname)s] %(message)s", "%Y-%m-%d %H:%M:%S"))
        log.addHandler(h)
    return log


def is_healthy() -> bool:
    try:
        with urllib.request.urlopen(HEALTH_URL, timeout=2) as r:
            return r.status == 200
    except Exception:
        return False


def acquire_lock():
    try:
        import msvcrt
        fh = open(LOCK_FILE, "a+")
        fh.seek(0)
        msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        fh.truncate(0)
        fh.write(str(os.getpid()))
        fh.flush()
        return fh
    except Exception:
        return None


def find_python_exe() -> str:
    exe = sys.executable
    if exe.lower().endswith("pythonw.exe"):
        cand = exe[:-11] + "python.exe"
        if os.path.isfile(cand):
            return cand
    return exe


def write_pid(path: str, pid: int):
    try:
        with open(path, "w", encoding="ascii") as fh:
            fh.write(str(pid))
    except OSError:
        pass


def remove_file(path: str):
    try:
        if os.path.exists(path):
            os.remove(path)
    except OSError:
        pass


def main():
    log = get_logger()
    lock = acquire_lock()
    if lock is None:
        log.info("Duplicate ClipSnap supervisor blocked by lock.")
        return
    if is_healthy():
        log.info("ClipSnap backend already running on %s:%s.", HOST, PORT)
        lock.close()
        return

    remove_file(STOP_FLAG)
    write_pid(SUP_PID_FILE, os.getpid())
    py = find_python_exe()
    attempt = 0
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

    try:
        while attempt <= MAX_RETRIES:
            if os.path.exists(STOP_FLAG):
                break
            started = time.time()
            out_log = os.path.join(LOG_DIR, "uvicorn.out.log")
            err_log = os.path.join(LOG_DIR, "uvicorn.err.log")
            try:
                with open(out_log, "ab") as fo, open(err_log, "ab") as fe:
                    proc = subprocess.Popen(
                        [py, "-m", "uvicorn", "main:app", "--host", HOST, "--port", str(PORT)],
                        cwd=BACKEND_DIR,
                        stdout=fo,
                        stderr=fe,
                        stdin=subprocess.DEVNULL,
                        creationflags=flags,
                    )
                    write_pid(PID_FILE, proc.pid)
                    log.info("Started ClipSnap uvicorn PID %s (attempt %s/%s)", proc.pid, attempt + 1, MAX_RETRIES + 1)
                    while proc.poll() is None:
                        if os.path.exists(STOP_FLAG):
                            proc.terminate()
                            try:
                                proc.wait(timeout=5)
                            except subprocess.TimeoutExpired:
                                proc.kill()
                            break
                        time.sleep(1.0)
                    log.warning("ClipSnap uvicorn PID %s exited code %s", proc.pid, proc.returncode)
            except Exception as exc:
                log.error("Failed launching uvicorn: %s", exc)
            finally:
                remove_file(PID_FILE)

            if os.path.exists(STOP_FLAG):
                break
            attempt = 0 if (time.time() - started >= 300) else attempt + 1
            if attempt > MAX_RETRIES:
                log.error("Max retries reached; stopping supervisor.")
                break
            time.sleep(RETRY_DELAYS[min(attempt - 1, len(RETRY_DELAYS) - 1)])
    finally:
        remove_file(PID_FILE)
        remove_file(SUP_PID_FILE)
        lock.close()


if __name__ == "__main__":
    main()
