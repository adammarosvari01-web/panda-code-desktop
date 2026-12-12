#!/usr/bin/env sh
# Adds Panda Code to the app menu and desktop. Needs: python3 with PySide6 (incl. QtWebEngine), node, and Ollama.
set -e
dir=$(cd "$(dirname "$0")" && pwd)
python3 -c 'import PySide6.QtWebEngineWidgets' 2>/dev/null || { echo "Missing PySide6. Run: pip install --user PySide6"; exit 1; }
command -v node >/dev/null || { echo "Missing node."; exit 1; }
file=panda-code-desktop.desktop
mkdir -p "$HOME/.local/share/applications"
cat > "$HOME/.local/share/applications/$file" <<EOF
[Desktop Entry]
Type=Application
Name=Panda Code
Comment=Local AI coding agent
Exec=$(command -v python3) "$dir/app.py"
Icon=$dir/assets/icon.png
Terminal=false
Categories=Development;
StartupWMClass=panda-code-desktop
EOF
chmod +x "$HOME/.local/share/applications/$file"
[ -d "$HOME/Desktop" ] && install -m755 "$HOME/.local/share/applications/$file" "$HOME/Desktop/$file"
echo "Installed."
