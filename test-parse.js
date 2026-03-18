const axios = require('axios');

axios.get('https://www.ffzy1.tv/index.php/vod/detail/id/91690.html', {
  headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36' },
  timeout: 15000
}).then(r => {
  console.log('html length:', r.data.length);
  const m = r.data.match(/([^$\s]+)\$(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/g);
  console.log('matches:', m ? m.slice(0, 3) : 'none');
  // 看看 m3u8 关键字是否存在
  console.log('contains m3u8:', r.data.includes('m3u8'));
  // 看看 $ 符号附近的内容
  const idx = r.data.indexOf('$http');
  if (idx > -1) {
    console.log('sample around $http:', r.data.slice(idx - 30, idx + 80));
  }
}).catch(e => console.error('error:', e.message));
