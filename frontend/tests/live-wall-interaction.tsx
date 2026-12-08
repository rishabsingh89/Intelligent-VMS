// Synthetic cameras only; no backend or camera network requests.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import LiveCamerasView from '../src/components/LiveCamerasView';
import type { Camera } from '../src/api';
import '../src/styles.css';
import '../src/command-centre.css';
import '../src/eyroviz-theme.css';
import '../src/cctv-wall.css';
const fixtures = Array.from({ length: 3 }, (_, i) => ({
  id: `camera-${i}`, name: `Camera ${i}`, location: 'City',
  status: i === 1 ? 'running' : 'stopped', connection_status: i === 1 ? 'online' : 'stopped',
  source_type: 'rtsp', ai_enabled: false, video_id: null, filename: '', duration_seconds: null, segments: [],
} satisfies Camera));
const noop = () => {};

function Fixture() {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [location, setLocation] = useState('all');
  const [action, setAction] = useState('');
  const cameras = fixtures;
  const viewer = new URLSearchParams(window.location.search).has('viewer');
  const focused = cameras.find(camera => camera.id === search);
  const visibleCameras = cameras.filter(camera =>
    (location === 'all' || location === `location:${camera.location}`) &&
    (filter !== 'not-live' || camera.connection_status !== 'online') &&
    (focused ? camera.id === focused.id : `${camera.name} ${camera.location} ${camera.id}`.toLowerCase().includes(search.toLowerCase())),
  );
  return <div className="workspace cctv-view"><LiveCamerasView
    cameras={cameras} visibleCameras={visibleCameras} userId="wall-test" cameraLocations={['City']}
    permissions={viewer ? ['camera.read'] : ['camera.read', 'camera.manage', 'recording.read']}
    cameraSearch={search} cameraFilter={filter} cameraLocationFilter={location} cameraPage={0} camerasPerPage={6} controlRoom={false}
    onCameraSearchChange={setSearch} onCameraFilterChange={setFilter} onCameraLocationFilterChange={setLocation}
    onCameraPageChange={noop} onCamerasPerPageChange={noop} onToggleControlRoom={noop} onOpenAddCamera={noop}
    onOpenCameraSettings={camera => setAction(`Settings: ${camera.id}`)}
    onOpenCameraRecordings={camera => setAction(`Recordings: ${camera.id}`)}
    renderCameraCard={camera => <article className="camera-card" aria-label={camera.name}><div className="camera-screen">{camera.name}</div></article>}
  /><output aria-label="Last fixture action">{action}</output></div>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
