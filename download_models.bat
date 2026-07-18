@echo off
REM Download the default models listed in models.json via the HF mirror.
REM Pure ASCII. Requires curl (ships with Windows 10+).
setlocal
cd /d "%~dp0"
if not exist models mkdir models

node -e "const fs=require('fs'),{execSync}=require('child_process');const j=JSON.parse(fs.readFileSync('models.json','utf8'));const mirror=j.mirror||'https://hf-mirror.com';let fails=0;for(const m of (j.models||[])){if(!m.repo){console.log('SKIP (no repo in models.json): '+(m.saveAs||m.file));continue;}const url=mirror+'/'+m.repo+'/resolve/main/'+encodeURIComponent(m.remote||m.file);const out='models/'+(m.saveAs||m.file);if(fs.existsSync(out)){console.log('EXISTS: '+out);continue;}console.log('GET '+url);try{execSync('curl -L -o \"'+out+'\" \"'+url+'\"',{stdio:'inherit',timeout:600000});}catch(e){console.log('FAILED: '+(m.saveAs||m.file)+'  ->  '+url);fails++;}}console.log(fails?('\n'+fails+' download(s) failed - get those files manually into models/'):'\nAll default models downloaded.');"

echo.
echo Tip: if a download failed, open models.json, fix the "repo"/"remote" fields,
echo or place the file manually into models/ (the local name MUST match "saveAs").
pause
