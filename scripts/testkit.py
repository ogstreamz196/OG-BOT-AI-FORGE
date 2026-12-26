"""Shared by the kit's tests."""
import os


def grow(f, size: int) -> None:
    """Make an open, empty file look `size` bytes long without filling the disk. Windows writes every byte unless the file is
    marked sparse first: the model tests wrote 40 GB and never finished on the owner's PC (2026-12-26)."""
    if os.name == "nt":
        import ctypes, msvcrt
        from ctypes import wintypes
        call = ctypes.windll.kernel32.DeviceIoControl
        call.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD,
                         ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
        if not call(msvcrt.get_osfhandle(f.fileno()), 0x900C4, None, 0, None, 0, ctypes.byref(wintypes.DWORD()), None):
            raise OSError("this disk can't hold sparse files: the model tests would fill it")
    f.truncate(size)
