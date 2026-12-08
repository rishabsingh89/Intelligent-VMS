// Layout-only fixture: no connections to live cameras or deployment APIs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const root = fileURLToPath(new URL('../', import.meta.url));
const server = await createServer({root, server:{middlewareMode:true,hmr:false},appType:'custom'});
try {
  const {default: View} = await server.ssrLoadModule('/src/components/LiveCamerasView.tsx');
  const cameras = Array.from({length:6}, (_,i)=>({id:`cam-${i}`,name:['College Junction','Market Road','North Entrance','Hospital Road','Parking Area','South Entrance'][i],location:'City Centre',status:'running',connection_status:i===1?'offline':'online'}));
  const html = renderToStaticMarkup(h(View, {
    cameras,visibleCameras:cameras,pagedCameras:cameras,cameraLocations:['City Centre'],alerts:[],permissions:['camera.read','camera.manage'],
    cameraSearch:'',cameraFilter:'all',cameraLocationFilter:'all',gridColumns:'auto',cameraPage:0,camerasPerPage:6,batchBusy:false,controlRoom:false,
    renderCameraCard:c=>h('article',{className:'camera-card',key:c.id},
      h('div',{className:'camera-screen'},h('div',{className:'camera-placeholder'},h('strong',null,c.connection_status==='offline'?'Camera offline · retrying':'Camera preview area')),
        h('span',{className:`camera-live ${c.connection_status}`},c.connection_status.toUpperCase())),
      h('div',{className:'camera-card-info'},h('div',null,h('strong',null,c.name),h('small',null,c.location),h('small',null,'Recording: Waiting'))),
      h('details',{className:'camera-tile-controls'},h('summary',null,'Controls'),h('div',{className:'camera-card-actions'},h('button',null,'Stop'),h('button',null,'Restart'))))
  }));
  const css=['styles','dashboard','workspace','branding','command-centre','eyroviz-theme','cctv-wall'].map(n=>`<link rel="stylesheet" href="${pathToFileURL(path.join(root,'src',n+'.css'))}">`).join('');
  const output=path.join(os.tmpdir(),'vms-cctv-preview.html');
  fs.writeFileSync(output,`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${css}</head><body><div class="workspace cctv-view night-wall"><aside class="sidebar"><div class="brand">EYROVIZ</div><nav class="sidebar-nav"><button>Dashboard</button><button class="nav-active">Live View</button><button>Saved Videos</button><button>Settings</button></nav></aside><main class="main"><header>Eyroviz / Live View <span>Layout preview · six cameras</span></header><div class="page-stage">${html}</div></main></div></body></html>`);
  console.log(output);
  if (process.argv.includes('--serve')) {
    const preview = fs.readFileSync(output, 'utf8').replaceAll(/file:\/\/\/[^"\s]+\/src\//g, '/src/');
    http.createServer((request, response) => {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      if (pathname === '/') {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(preview);
      } else if (/^\/src\/[a-z-]+\.css$/.test(pathname) && fs.existsSync(path.join(root, pathname))) {
        response.setHeader('Content-Type', 'text/css');
        response.end(fs.readFileSync(path.join(root, pathname)));
      } else {
        response.writeHead(404);
        response.end();
      }
    }).listen(4179, '127.0.0.1', () => console.log('Layout preview: http://127.0.0.1:4179'));
  }
} finally {await server.close();}
