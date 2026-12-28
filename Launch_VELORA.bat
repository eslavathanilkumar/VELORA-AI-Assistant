@echo off
cd /d "%~dp0"
if exist ".venv\Scripts\pythonw.exe" (
    start "" ".venv\Scripts\pythonw.exe" "launcher\velora_app.py"
) else if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" "launcher\velora_app.py"
) else (
    python "launcher\velora_app.py"
)
