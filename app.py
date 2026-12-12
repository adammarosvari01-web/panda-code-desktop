#!/usr/bin/env python3
"""Panda Code desktop: a frameless Qt window around the panda.js engine (bridge.js)."""
import json
import os
import shutil
import sys
import time
from pathlib import Path

from PySide6.QtCore import QObject, QProcess, Qt, QUrl, Signal, Slot
from PySide6.QtGui import QColor, QDesktopServices, QIcon
from PySide6.QtWebChannel import QWebChannel
from PySide6.QtWebEngineCore import QWebEnginePage
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication, QFileDialog, QMainWindow

ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))  # _MEIPASS: inside the .exe
WINDOWS = sys.platform == "win32"
DATA = Path.home() / ".panda"


class Backend(QObject):
    msg = Signal(str)

    def __init__(self, win):
        super().__init__()
        self.win = win
        self.proc = None
        self.buf = b""

    @Slot()
    def start(self):
        """Called by the page once it is listening, so no engine message is lost."""
        if self.proc:
            self.proc.blockSignals(True)
            self.proc.closeWriteChannel()
            self.proc.waitForFinished(3000)
        bundled = ROOT / "node.exe"  # shipped inside the .exe
        node = str(bundled) if bundled.exists() else shutil.which("node") or str(Path.home() / ".local/bin/node")
        self.buf = b""
        self.proc = QProcess(self)
        self.proc.setWorkingDirectory(str(Path.home()))
        self.proc.readyReadStandardOutput.connect(self._read)
        self.proc.finished.connect(self._exited)
        self.proc.setProcessChannelMode(QProcess.ForwardedErrorChannel)
        self.proc.start(node, [str(ROOT / "bridge.js")])

    # Both must be declared slots: connecting an undeclared method changes this object's Qt meta-object
    # after the web channel has read it, and the page then silently stops receiving signals.
    @Slot()
    def _exited(self):
        self.msg.emit(json.dumps({"t": "exit"}))

    @Slot()
    def _read(self):
        self.buf += bytes(self.proc.readAllStandardOutput())
        *lines, self.buf = self.buf.split(b"\n")
        for line in lines:
            self.msg.emit(line.decode("utf-8", "replace"))

    @Slot(str)
    def send(self, text):
        if self.proc and self.proc.state() == QProcess.Running:
            self.proc.write((text + "\n").encode())

    @Slot(result=str)
    def pickFolder(self):
        return QFileDialog.getExistingDirectory(self.win, "Choose project folder", str(Path.home()))

    @Slot(result="QStringList")
    def pickFiles(self):
        return QFileDialog.getOpenFileNames(self.win, "Attach files", str(Path.home()))[0]

    @Slot(result=str)
    def pasteImage(self):
        img = QApplication.clipboard().image()
        if img.isNull():
            return ""
        folder = DATA / "desktop-paste"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"paste-{int(time.time() * 1000)}.png"
        img.save(str(path))
        return str(path)

    @Slot(str)
    def copy(self, text):
        QApplication.clipboard().setText(text)

    @Slot(str)
    def window(self, action):
        w = self.win
        if action == "min":
            w.showMinimized()
        elif action == "max":
            w.showNormal() if w.isMaximized() else w.showMaximized()
        elif action == "close":
            w.close()
        elif action == "move" and w.windowHandle():
            w.windowHandle().startSystemMove()
        elif action.startswith("size:") and w.windowHandle() and not w.isMaximized():
            edges = {"l": Qt.LeftEdge, "r": Qt.RightEdge, "t": Qt.TopEdge, "b": Qt.BottomEdge}
            flags = None
            for c in action[5:]:
                flags = edges[c] if flags is None else flags | edges[c]
            w.windowHandle().startSystemResize(flags)

    def stop(self):
        if self.proc:
            self.proc.blockSignals(True)
            self.proc.closeWriteChannel()  # the engine saves the conversation and exits
            if not self.proc.waitForFinished(4000):
                self.proc.kill()


class Page(QWebEnginePage):
    def acceptNavigationRequest(self, url, kind, main):
        if url.scheme() in ("http", "https"):
            QDesktopServices.openUrl(url)
            return False
        return url.scheme() in ("file", "qrc")

    def javaScriptConsoleMessage(self, level, message, line, source):
        print(f"[ui] {source}:{line} {message}", file=sys.stderr)


class Window(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowFlags(Qt.FramelessWindowHint | Qt.Window)
        self.setWindowTitle("Panda Code")
        self.resize(1440, 900)
        self.setMinimumSize(820, 560)
        self.view = QWebEngineView(self)
        page = Page(self.view)
        page.setBackgroundColor(QColor("#141414"))
        self.view.setPage(page)
        self.view.setContextMenuPolicy(Qt.DefaultContextMenu)
        self.backend = Backend(self)
        channel = QWebChannel(page)
        channel.registerObject("py", self.backend)
        page.setWebChannel(channel)
        self.setCentralWidget(self.view)
        self.view.load(QUrl.fromLocalFile(str(ROOT / "ui" / "index.html")))

    def closeEvent(self, event):
        self.backend.stop()
        super().closeEvent(event)


def main():
    if WINDOWS:  # own taskbar icon instead of the generic Python one
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("pandacode.desktop")
    app = QApplication(sys.argv)
    app.setApplicationName("Panda Code")
    app.setDesktopFileName("panda-code-desktop")
    app.setWindowIcon(QIcon(str(ROOT / "assets" / "icon.png")))
    win = Window()
    win.show()
    shot = os.environ.get("PANDA_SHOT")  # developer check: save a screenshot and quit
    if shot:
        from PySide6.QtCore import QTimer

        def grab():
            win.view.grab().save(shot)
            win.close()

        script = os.environ.get("PANDA_SHOT_JS")
        if script:
            QTimer.singleShot(4000, lambda: win.view.page().runJavaScript(script))
        QTimer.singleShot(int(os.environ.get("PANDA_SHOT_MS", "7000")), grab)
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
