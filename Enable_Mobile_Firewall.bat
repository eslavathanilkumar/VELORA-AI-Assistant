@echo off
echo Requesting Administrator permission to allow VELORA Mobile Linking on ports 8000 and 8443...
powershell -NoProfile -Command "Start-Process cmd -Verb RunAs -Wait -ArgumentList '/c netsh advfirewall firewall delete rule name=\"VELORA AI Assistant\" >nul 2>&1 & netsh advfirewall firewall add rule name=\"VELORA AI Assistant\" dir=in action=allow protocol=TCP localport=8000,8443 profile=any'"
echo Done!
pause
