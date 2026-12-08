import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
const server = await createServer({ root: fileURLToPath(new URL('../', import.meta.url)), server: { middlewareMode: true, hmr: false }, appType: 'custom' });
try {
  const { storageCommands, databaseCommands } = await server.ssrLoadModule('/src/components/storageCommands.ts');
  const linux = storageCommands('linux', true, 'folder', '/mnt/drive two/vms');
  assert.equal(linux.check, "sudo bash ./configure-storage.sh --host-path '/mnt/drive two/vms' --check-only");
  assert.equal(linux.apply, "sudo bash ./configure-storage.sh --host-path '/mnt/drive two/vms' --migrate");
  assert.equal(storageCommands('linux', true, 'folder', 'D:/disk'), null);
  assert.equal(storageCommands('linux', true, 'folder', '/mnt/disk,one'), null);
  assert.equal(storageCommands('linux', true, 'folder', '/mnt/disk\ncommand'), null);
  assert.match(storageCommands('linux', true, 'volume', 'existing-recordings').apply, /--volume-name 'existing-recordings' --migrate$/);
  assert.equal(storageCommands('linux', true, 'nfs', 'vms-nfs', {server:'192.168.1.50', exportPath:'/volume1/cctv'}).apply,
    "sudo bash ./configure-nfs-storage.sh --server '192.168.1.50' --export '/volume1/cctv' --volume-name 'vms-nfs' --migrate");
  assert.equal(storageCommands('linux', true, 'nfs', 'vms-nfs', {server:'192.168.1.50', exportPath:'/volume1/cctv', version:'3', nolock:true}).apply,
    "sudo bash ./configure-nfs-storage.sh --server '192.168.1.50' --export '/volume1/cctv' --volume-name 'vms-nfs' --nfs-version '3' --nolock --migrate");
  assert.equal(storageCommands('linux', true, 'nfs', 'vms-nfs', {server:'bad,host', exportPath:'/volume1/cctv'}), null);
  assert.equal(databaseCommands(true, 'nfs', {nfsServer:'192.168.1.50', nfsExport:'/volume1/pg', nfsVersion:'4', volumeName:'vms-nfs-postgres'}).apply,
    "sudo bash ./configure-db-storage.sh --nfs-server '192.168.1.50' --nfs-export '/volume1/pg' --volume-name 'vms-nfs-postgres' --migrate");
  assert.equal(databaseCommands(true, 'external', {extHost:'10.75.94.20', extPort:'5432', extDb:'intelligent_vms', extUser:'vms_admin'}).apply,
    "sudo bash ./configure-db-storage.sh --external-host '10.75.94.20' --port 5432 --db 'intelligent_vms' --user 'vms_admin' --apply");
  assert.equal(databaseCommands(true, 'external', {extHost:'postgres', extPort:'5432', extDb:'intelligent_vms', extUser:'vms_admin'}), null);
  const { recordingStatus } = await server.ssrLoadModule('/src/components/recordingStatus.ts');
  assert.match(recordingStatus('process_limited'), /thread limit/);
  assert.match(recordingStatus('storage_full'), /Storage full/);
  assert.equal(recordingStatus('online'), 'Saving');
  assert.match(storageCommands('linux', true, 'folder', "/mnt/drive's").apply, /'\"'\"'/);
  assert.equal(storageCommands('windows', false, 'folder', "D:/drive's").apply, "./scripts/configure-storage.ps1 -HostPath 'D:/drive''s' -DataReady");
  console.log('PASS: Linux/Bash drive migration commands, Windows compatibility, whitespace/quote handling and invalid input');
} finally { await server.close(); }
