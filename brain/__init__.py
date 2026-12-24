import subprocess

# Keeps helper programs from flashing a window when Windows starts the evening job.
HIDDEN = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
