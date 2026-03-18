const { spawn } = require('child_process');

const ffmpeg = process.argv[2] || 'D:\\install\\ffmpeg8.1\\bin\\ffmpeg.exe';
const url = process.argv[3];

if (!url) {
  console.log('Usage: node test-duration.js <ffmpeg-path> <m3u8-url>');
  process.exit(1);
}

console.log('Probing:', url);
const proc = spawn(ffmpeg, ['-loglevel', 'info', '-i', url], {
  stdio: ['ignore', 'ignore', 'pipe']
});

let stderr = '';
proc.stderr.on('data', chunk => {
  stderr += chunk.toString();
  process.stdout.write(chunk.toString());
});

proc.on('close', () => {
  const m = stderr.match(/Duration:\s*([^\n,]+)/);
  console.log('\n\nDuration line:', m ? m[0] : 'NOT FOUND');
});

setTimeout(() => { proc.kill(); }, 8000);
