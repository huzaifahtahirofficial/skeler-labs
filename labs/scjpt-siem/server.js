'use strict';
// Skeler Labs - scjpt-siem
//
// Zero-dependency Node HTTP server for the SCJPT Phase 2 SOC lab. Serves a
// static SIEM console and a small API over a fixed per-engagement telemetry
// dataset. The lab flag is read from a private file at startup, unlinked and
// kept in memory only; alert verdicts live solely on the server.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FLAG_FILE = process.env.LAB_FLAG_FILE || '';
let LAB_FLAG = '';
if (FLAG_FILE) {
  try {
    LAB_FLAG = fs.readFileSync(FLAG_FILE, 'utf8').trim();
  } catch (err) {
    console.error('scjpt-siem: cannot read flag file');
  }
  try {
    fs.unlinkSync(FLAG_FILE);
  } catch (err) {
    /* ignore */
  }
  delete process.env.LAB_FLAG_FILE;
}
if (!/^SKLER\{[A-Za-z0-9_-]+\}$/.test(LAB_FLAG)) {
  console.error('scjpt-siem: LAB_FLAG is missing or invalid');
  process.exit(1);
}

const PORT = 8080;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DAY = '2026-12-18';
const T = (clock) => DAY + 'T' + clock + '.000Z';
const PREV = (clock) => '2026-12-17T' + clock + '.000Z';

function mulberry32(a) {
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const seed = crypto.createHash('sha256').update('scjpt-siem:' + LAB_FLAG).digest().readUInt32LE(0);
const rng = mulberry32(seed);

function shuffle(items) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function buildEvents() {
  const events = [];
  const add = (timestamp, fields) => {
    const event = Object.assign(
      {
        '@timestamp': timestamp,
        event: {},
      },
      fields
    );
    events.push(event);
    return event;
  };

  // ---- Baseline: nightly backup traffic from WIN02 to the backup server ----
  const backupEvent = (timestamp) =>
    add(timestamp, {
      host: { name: 'WIN02', ip: '10.66.10.15' },
      event: { code: '3', action: 'network_connection', module: 'sysmon', dataset: 'sysmon.events' },
      user: { name: 'NT AUTHORITY\\SYSTEM' },
      process: {
        name: 'AsterionBackupAgent.exe',
        command_line: '"C:\\Program Files\\Asterion Backup\\agent.exe" --job nightly',
      },
      source: { ip: '10.66.10.15', port: '49822' },
      destination: { ip: '10.66.10.30', port: '443' },
      network: { bytes: 4209182720, transport: 'tcp' },
      message:
        'Outbound TLS session to backup.corp.internal (10.66.10.30:443) by AsterionBackupAgent.exe (nightly job)',
    });

  const backupServerEvent = (timestamp) =>
    add(timestamp, {
      host: { name: 'BACKUP01', ip: '10.66.10.30' },
      event: { code: 'BACKUP', action: 'backup_session_completed', module: 'backup', dataset: 'backup.jobs' },
      user: { name: 'backup-svc' },
      process: { name: 'backupd' },
      source: { ip: '10.66.10.15' },
      destination: { ip: '10.66.10.30', port: '443' },
      network: { bytes: 4209182720 },
      message:
        'Nightly backup session for WIN02 completed. Schedule: daily 02:00 UTC. Agent: AsterionBackupAgent v4.2',
    });

  backupEvent(PREV('02:00:03'));
  backupServerEvent(PREV('02:00:10'));
  backupEvent(T('02:00:04'));
  backupServerEvent(T('02:00:11'));

  // ---- Change management context ----
  add(T('07:00:00'), {
    host: { name: 'itsm.corp.internal', ip: '10.66.10.9' },
    event: { code: 'CHG', action: 'change_approved', module: 'itsm', dataset: 'change_management' },
    user: { name: 'security-ops' },
    change: { ticket: 'CHG-2041', status: 'Approved', owner: 'security-ops@corp.internal' },
    message:
      'Change CHG-2041 approved: authenticated vulnerability scan from 10.66.10.200 against 10.66.10.0/24 between 07:30 and 10:00 UTC. Credential test module enabled against Windows and Linux hosts.',
  });

  add(T('07:05:00'), {
    host: { name: 'itsm.corp.internal', ip: '10.66.10.9' },
    event: { code: 'CHG', action: 'change_approved', module: 'itsm', dataset: 'change_management' },
    user: { name: 'it-operations' },
    change: { ticket: 'CHG-2052', status: 'Approved', owner: 'it-operations@corp.internal' },
    message:
      'Change CHG-2052 approved: IT Operations registers the AsterionPatchCheck scheduled task on WIN02 from management workstation 10.66.10.40 at 07:30 UTC.',
  });

  add(T('07:28:00'), {
    host: { name: 'SCANNER01', ip: '10.66.10.200' },
    event: { code: 'SCAN', action: 'authenticated_scan_started', module: 'vuln_scanner', dataset: 'scanner.log' },
    user: { name: 'svc_scanner' },
    change: { ticket: 'CHG-2041' },
    target: { network: '10.66.10.0/24' },
    message:
      'Authenticated vulnerability scan started (project CHG-2041). Targets: 10.66.10.11-15. Credential test module enabled.',
  });

  // ---- FP4: approved scheduled task creation on WIN02 from IT workstation ----
  add(T('07:30:00'), {
    host: { name: 'WIN02', ip: '10.66.10.15' },
    event: { code: '4698', action: 'scheduled_task_created', module: 'windows.security', dataset: 'windows.security' },
    user: { name: 'CORP\\itadmin' },
    source: { ip: '10.66.10.40', port: '51422' },
    destination: { ip: '10.66.10.15', port: '5985' },
    process: { name: 'wsmprovhost.exe' },
    task: {
      name: '\\AsterionPatchCheck',
      action: 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\ProgramData\\Asterion\\patch-check.ps1',
      schedule: 'Daily 03:30',
    },
    winlog: { channel: 'Security', event_id: '4698' },
    message:
      'A scheduled task was created. TaskName: \\AsterionPatchCheck Author: CORP\\itadmin Source: 10.66.10.40',
  });

  // ---- FP5: benign encoded PowerShell inventory task on WIN02 ----
  add(T('07:45:02'), {
    host: { name: 'WIN02', ip: '10.66.10.15' },
    event: { code: '1', action: 'process_create', module: 'sysmon', dataset: 'sysmon.events' },
    user: { name: 'NT AUTHORITY\\SYSTEM' },
    process: {
      name: 'powershell.exe',
      command_line:
        'powershell.exe -NoProfile -NonInteractive -EncodedCommand RwBlAHQALQBDAG8AbQBwAHUAdABlAHIASQBuAGYAbwAgAHwAIABPAHUAdAAtAEYAaQBsAGUAIABDADoAXABQAHIAbwBnAHIAYQBtAEQAYQB0AGEAXABBAHMAdABlAHIAaQBvAG4AXABpAG4AdgBlAG4AdABvAHIAeQAuAHQAeAB0AA==',
      parent: { name: 'svchost.exe' },
      parent_command_line: 'C:\\Windows\\System32\\svchost.exe -k netsvcs -p -s Schedule',
    },
    winlog: { channel: 'Microsoft-Windows-Sysmon/Operational', event_id: '1' },
    message: 'Process Create: powershell.exe (parent svchost.exe - Task Scheduler)',
  });

  add(T('07:45:03'), {
    host: { name: 'WIN02', ip: '10.66.10.15' },
    event: { code: '4104', action: 'script_block_logged', module: 'powershell', dataset: 'powershell.operational' },
    user: { name: 'NT AUTHORITY\\SYSTEM' },
    process: { name: 'powershell.exe' },
    file: {
      path: 'C:\\ProgramData\\Asterion\\inventory.ps1',
      signature: 'Asterion Corp (valid)',
    },
    message:
      'ScriptBlock matches allowlisted Asterion inventory script: Get-ComputerInfo | Out-File C:\\ProgramData\\Asterion\\inventory.txt. Task: AsterionInventory (weekly).',
  });

  add(T('07:45:05'), {
    host: { name: 'WIN02', ip: '10.66.10.15' },
    event: { code: '4688', action: 'process_created', module: 'windows.security', dataset: 'windows.security' },
    user: { name: 'NT AUTHORITY\\SYSTEM' },
    creator: { name: 'NT AUTHORITY\\SYSTEM' },
    process: {
      name: 'powershell.exe',
      command_line:
        'powershell.exe -NoProfile -NonInteractive -EncodedCommand RwBlAHQALQBDAG8AbQBwAHUAdABlAHIASQBuAGYAbwAgAHwAIABPAHUAdAAtAEYAaQBsAGUAIABDADoAXABQAHIAbwBnAHIAYQBtAEQAYQB0AGEAXABBAHMAdABlAHIAaQBvAG4AXABpAG4AdgBlAG4AdABvAHIAeQAuAHQAeAB0AA==',
      parent: { name: 'svchost.exe' },
    },
    winlog: { channel: 'Security', event_id: '4688' },
    message: 'A new process has been created: powershell.exe (creator svchost.exe)',
  });

  // ---- FP2: authorized scanner SSH failures on NIX01 ----
  const sshUsers = ['admin', 'ubuntu', 'deploy', 'devops'];
  sshUsers.forEach((user, index) => {
    add(T('08:00:0' + (index + 1)), {
      host: { name: 'NIX01', ip: '10.66.10.12' },
      event: { code: 'SSHD', action: 'ssh_login_failed', module: 'auditd', dataset: 'auditd.log' },
      user: { name: user },
      source: { ip: '10.66.10.200', port: String(51022 + index) },
      destination: { ip: '10.66.10.12', port: '22' },
      process: { name: 'sshd' },
      message:
        (index === 0 ? 'Failed password for invalid user ' : 'Failed password for ') +
        user +
        ' from 10.66.10.200 port ' +
        (51022 + index) +
        ' ssh2',
    });
  });

  // ---- FP1: authorized scanner credential test against WIN02 ----
  for (let i = 0; i < 10; i += 1) {
    const sec = String(10 + i);
    add(T('08:05:' + sec), {
      host: { name: 'WIN02', ip: '10.66.10.15' },
      event: { code: '4625', action: 'logon_failed', module: 'windows.security', dataset: 'windows.security' },
      user: { name: 'CORP\\Administrator' },
      source: { ip: '10.66.10.200', port: String(40100 + i) },
      destination: { ip: '10.66.10.15', port: '5985' },
      process: { name: 'wsmprovhost.exe' },
      winlog: { channel: 'Security', event_id: '4625', logon_type: '3' },
      message:
        'An account failed to log on. User: CORP\\Administrator Logon Type: 3 Source Network Address: 10.66.10.200 Process: wsmprovhost.exe',
    });
  }

  add(T('08:10:00'), {
    host: { name: 'SCANNER01', ip: '10.66.10.200' },
    event: { code: 'SCAN', action: 'authenticated_scan_completed', module: 'vuln_scanner', dataset: 'scanner.log' },
    user: { name: 'svc_scanner' },
    change: { ticket: 'CHG-2041' },
    summary: { hosts_scanned: 14, ssh_failures: 4, winrm_failures: 10 },
    message:
      'Authenticated scan completed (CHG-2041). 14 hosts checked. Credential testing produced 4 SSH failures on NIX01 and 10 WinRM failures on WIN02; no credentials were recovered.',
  });

  // ---- Attack: WEB01 reconnaissance and web shell ----
  add(T('09:00:30'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'NET', action: 'connection_allowed', module: 'firewall', dataset: 'network_flow' },
    source: { ip: '10.66.10.5', port: '41002' },
    destination: { ip: '10.66.10.11', port: '80' },
    message: 'Inbound TCP connection from 10.66.10.5 to 10.66.10.11:80 (burst of port probes across 10.66.10.11-15)',
  });

  add(T('09:05:12'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'HTTP', action: 'http_request', module: 'web', dataset: 'web_access' },
    user: { name: 'wwwdata' },
    process: { name: 'php' },
    source: { ip: '10.66.10.5', port: '53210' },
    destination: { ip: '10.66.10.11', port: '80' },
    http: { request: { method: 'POST' }, response: { status_code: 200 } },
    url: { original: '/portal/upload.php' },
    file: { name: 'shell.php', path: '/srv/web01/www/portal/uploads/shell.php' },
    message:
      'POST /portal/upload.php HTTP/1.1 200 - multipart/form-data filename="shell.php" stored at /portal/uploads/shell.php',
  });

  add(T('09:05:13'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'FILE', action: 'file_create', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'wwwdata' },
    process: { name: 'php' },
    file: { path: '/srv/web01/www/portal/uploads/shell.php' },
    message: 'File created /srv/web01/www/portal/uploads/shell.php by wwwdata (process php)',
  });

  add(T('09:06:02'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'HTTP', action: 'http_request', module: 'web', dataset: 'web_access' },
    user: { name: 'wwwdata' },
    process: { name: 'php' },
    source: { ip: '10.66.10.5', port: '53211' },
    destination: { ip: '10.66.10.11', port: '80' },
    http: { request: { method: 'GET' }, response: { status_code: 200 } },
    url: { original: '/portal/uploads/shell.php?cmd=id' },
    message: 'GET /portal/uploads/shell.php?cmd=id HTTP/1.1 200 - executed by PHP',
  });

  add(T('09:06:03'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'wwwdata' },
    process: { name: 'sh', command_line: 'sh -c id', parent: { name: 'php' } },
    message: 'Process sh -c id spawned by php as wwwdata',
  });

  add(T('09:06:30'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'wwwdata' },
    process: {
      name: 'cat',
      command_line: 'cat /home/wwwdata/user.txt',
      parent: { name: 'sh' },
    },
    message: 'Process cat /home/wwwdata/user.txt spawned by sh as wwwdata',
  });

  // ---- Attack: WEB01 privilege escalation ----
  add(T('09:08:10'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'wwwdata' },
    process: { name: 'sudo', command_line: 'sudo -l', parent: { name: 'sh' } },
    message: 'Process sudo -l spawned by sh as wwwdata',
  });

  add(T('09:12:00'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'FILE', action: 'file_write', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'wwwdata' },
    process: { name: 'sh', command_line: 'sh -c echo ... > /opt/web01/backup.sh', parent: { name: 'php' } },
    file: { path: '/opt/web01/backup.sh' },
    message: 'File /opt/web01/backup.sh overwritten by wwwdata (file owner wwwdata)',
  });

  add(T('09:13:05'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'wwwdata' },
    process: {
      name: 'sudo',
      command_line: 'sudo -u webroot /opt/web01/backup.sh',
      parent: { name: 'sh' },
    },
    message: 'Process sudo -u webroot /opt/web01/backup.sh spawned by sh as wwwdata (NOPASSWD)',
  });

  add(T('09:13:06'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'webroot' },
    process: {
      name: 'backup.sh',
      command_line: 'sh /opt/web01/backup.sh',
      parent: { name: 'sudo' },
    },
    message: 'Process sh /opt/web01/backup.sh spawned by sudo as webroot',
  });

  add(T('09:13:07'), {
    host: { name: 'WEB01', ip: '10.66.10.11' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'webroot' },
    process: {
      name: 'cp',
      command_line: 'cp /srv/web01/root/root.txt /srv/web01/root/.env /tmp/',
      parent: { name: 'backup.sh' },
    },
    message: 'Process cp /srv/web01/root/root.txt /srv/web01/root/.env /tmp/ spawned by backup.sh as webroot',
  });

  // ---- Attack: lateral movement WEB01 -> NIX01 / NIX02 ----
  add(T('09:20:15'), {
    host: { name: 'NIX01', ip: '10.66.10.12' },
    event: { code: 'SSHD', action: 'ssh_login_success', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'devops' },
    source: { ip: '10.66.10.11', port: '52210' },
    destination: { ip: '10.66.10.12', port: '22' },
    process: { name: 'sshd' },
    message: 'Accepted password for devops from 10.66.10.11 port 52210 ssh2',
  });

  add(T('09:21:05'), {
    host: { name: 'NIX01', ip: '10.66.10.12' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'devops' },
    process: {
      name: 'sh',
      command_line: 'sh -c printf "... > /opt/deploy/deploy.sh"',
      parent: { name: 'sshd' },
    },
    file: { path: '/opt/deploy/deploy.sh' },
    message: 'Process sh spawned by sshd as devops overwrote /opt/deploy/deploy.sh',
  });

  add(T('09:21:18'), {
    host: { name: 'NIX01', ip: '10.66.10.12' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'nix01root' },
    process: {
      name: 'sh',
      command_line: '/bin/sh /opt/deploy/deploy.sh',
      parent: { name: 'deploy_daemon' },
    },
    message: 'Asterion deploy agent executed /opt/deploy/deploy.sh as nix01root',
  });

  add(T('09:21:19'), {
    host: { name: 'NIX01', ip: '10.66.10.12' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'nix01root' },
    process: {
      name: 'cp',
      command_line: 'cp /srv/nix01/root/root.txt /srv/nix01/fs/tmp/root.txt',
      parent: { name: 'sh' },
    },
    message: 'Process cp /srv/nix01/root/root.txt /srv/nix01/fs/tmp/root.txt spawned by sh as nix01root',
  });

  add(T('09:24:30'), {
    host: { name: 'NIX02', ip: '10.66.10.13' },
    event: { code: 'SSHD', action: 'ssh_login_success', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'devops' },
    source: { ip: '10.66.10.11', port: '52344' },
    destination: { ip: '10.66.10.13', port: '22' },
    process: { name: 'sshd' },
    message: 'Accepted password for devops from 10.66.10.11 port 52344 ssh2',
  });

  add(T('09:25:10'), {
    host: { name: 'NIX02', ip: '10.66.10.13' },
    event: { code: 'EXECVE', action: 'process_exec', module: 'auditd', dataset: 'auditd.log' },
    user: { name: 'devops' },
    process: {
      name: 'cat',
      command_line: 'cat /home/devops/mail/2026-12-18-win01-service-account.eml',
      parent: { name: 'sshd' },
    },
    message: 'Process cat /home/devops/mail/2026-12-18-win01-service-account.eml spawned by sshd as devops',
  });

  // ---- Attack: WIN01 brute force and WinRM foothold ----
  for (let i = 0; i < 12; i += 1) {
    const sec = String(i).padStart(2, '0');
    add(T('09:35:' + sec), {
      host: { name: 'WIN01', ip: '10.66.10.14' },
      event: { code: '4625', action: 'logon_failed', module: 'windows.security', dataset: 'windows.security' },
      user: { name: 'CORP\\svc_deploy' },
      source: { ip: '10.66.10.13', port: String(44000 + i) },
      destination: { ip: '10.66.10.14', port: '5985' },
      process: { name: 'wsmprovhost.exe' },
      winlog: { channel: 'Security', event_id: '4625', logon_type: '3' },
      message:
        'An account failed to log on. User: CORP\\svc_deploy Logon Type: 3 Source Network Address: 10.66.10.13 Process: wsmprovhost.exe',
    });
  }

  add(T('09:37:02'), {
    host: { name: 'WIN01', ip: '10.66.10.14' },
    event: { code: '4624', action: 'logon_success', module: 'windows.security', dataset: 'windows.security' },
    user: { name: 'CORP\\svc_deploy' },
    source: { ip: '10.66.10.13', port: '44120' },
    destination: { ip: '10.66.10.14', port: '5985' },
    process: { name: 'wsmprovhost.exe' },
    winlog: { channel: 'Security', event_id: '4624', logon_type: '3' },
    message:
      'An account was successfully logged on. User: CORP\\svc_deploy Logon Type: 3 Source Network Address: 10.66.10.13 Process: wsmprovhost.exe',
  });

  add(T('09:38:15'), {
    host: { name: 'WIN01', ip: '10.66.10.14' },
    event: { code: '1', action: 'process_create', module: 'sysmon', dataset: 'sysmon.events' },
    user: { name: 'CORP\\svc_deploy' },
    process: {
      name: 'powershell.exe',
      command_line:
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand dwBoAG8AYQBtAGkAIAAvAHAAcgBpAHYAOwAgAHMAYwBoAHQAYQBzAGsAcwAgAC8AcQB1AGUAcgB5ACAALwBmAG8AIABMAEkAUwBUACAALwB2AA==',
      parent: { name: 'wsmprovhost.exe' },
    },
    winlog: { channel: 'Microsoft-Windows-Sysmon/Operational', event_id: '1' },
    message: 'Process Create: powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand (parent wsmprovhost.exe)',
  });

  add(T('09:38:16'), {
    host: { name: 'WIN01', ip: '10.66.10.14' },
    event: { code: '4688', action: 'process_created', module: 'windows.security', dataset: 'windows.security' },
    user: { name: 'CORP\\svc_deploy' },
    creator: { name: 'CORP\\svc_deploy' },
    process: {
      name: 'powershell.exe',
      command_line:
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand dwBoAG8AYQBtAGkAIAAvAHAAcgBpAHYAOwAgAHMAYwBoAHQAYQBzAGsAcwAgAC8AcQB1AGUAcgB5ACAALwBmAG8AIABMAEkAUwBUACAALwB2AA==',
      parent: { name: 'wsmprovhost.exe' },
    },
    winlog: { channel: 'Security', event_id: '4688' },
    message: 'A new process has been created: powershell.exe (creator CORP\\svc_deploy)',
  });

  // ---- Attack: WIN01 scheduled task tampering and SAM dump ----
  add(T('09:40:22'), {
    host: { name: 'WIN01', ip: '10.66.10.14' },
    event: { code: '11', action: 'file_write', module: 'sysmon', dataset: 'sysmon.events' },
    user: { name: 'CORP\\svc_deploy' },
    process: {
      name: 'powershell.exe',
      command_line: 'powershell.exe -NoProfile -Command Set-Content -Path C:\\ProgramData\\Corp\\maintenance.ps1 -Value ...',
      parent: { name: 'wsmprovhost.exe' },
    },
    file: { path: 'C:\\ProgramData\\Corp\\maintenance.ps1' },
    winlog: { channel: 'Microsoft-Windows-Sysmon/Operational', event_id: '11' },
    message:
      'File write: C:\\ProgramData\\Corp\\maintenance.ps1 modified by CORP\\svc_deploy (process powershell.exe, parent wsmprovhost.exe)',
  });

  add(T('09:40:45'), {
    host: { name: 'WIN01', ip: '10.66.10.14' },
    event: { code: '1', action: 'process_create', module: 'sysmon', dataset: 'sysmon.events' },
    user: { name: 'NT AUTHORITY\\SYSTEM' },
    process: {
      name: 'powershell.exe',
      command_line:
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\ProgramData\\Corp\\maintenance.ps1',
      parent: { name: 'svchost.exe' },
      parent_command_line: 'C:\\Windows\\System32\\svchost.exe -k netsvcs -p -s Schedule',
    },
    task: { name: '\\CorpMaintenance', run_as: 'NT AUTHORITY\\SYSTEM' },
    winlog: { channel: 'Microsoft-Windows-Sysmon/Operational', event_id: '1' },
    message:
      'Process Create: powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\ProgramData\\Corp\\maintenance.ps1 as NT AUTHORITY\\SYSTEM (scheduled task CorpMaintenance)',
  });

  add(T('09:40:46'), {
    host: { name: 'WIN01', ip: '10.66.10.14' },
    event: { code: '1', action: 'process_create', module: 'sysmon', dataset: 'sysmon.events' },
    user: { name: 'NT AUTHORITY\\SYSTEM' },
    process: {
      name: 'reg.exe',
      command_line: 'reg.exe save HKLM\\SAM C:\\ProgramData\\Corp\\SAM.copy',
      parent: { name: 'powershell.exe' },
    },
    winlog: { channel: 'Microsoft-Windows-Sysmon/Operational', event_id: '1' },
    message:
      'Process Create: reg.exe save HKLM\\SAM C:\\ProgramData\\Corp\\SAM.copy (parent powershell.exe, user NT AUTHORITY\\SYSTEM)',
  });

  add(T('09:40:47'), {
    host: { name: 'WIN01', ip: '10.66.10.14' },
    event: { code: '4688', action: 'process_created', module: 'windows.security', dataset: 'windows.security' },
    user: { name: 'NT AUTHORITY\\SYSTEM' },
    creator: { name: 'NT AUTHORITY\\SYSTEM' },
    process: {
      name: 'reg.exe',
      command_line: 'reg.exe save HKLM\\SAM C:\\ProgramData\\Corp\\SAM.copy',
      parent: { name: 'powershell.exe' },
    },
    winlog: { channel: 'Security', event_id: '4688' },
    message:
      'A new process has been created: reg.exe save HKLM\\SAM C:\\ProgramData\\Corp\\SAM.copy (creator NT AUTHORITY\\SYSTEM)',
  });

  // ---- Attack: pass-the-hash to WIN02 ----
  add(T('09:50:20'), {
    host: { name: 'WIN02', ip: '10.66.10.15' },
    event: { code: '4624', action: 'logon_success', module: 'windows.security', dataset: 'windows.security' },
    user: { name: 'CORP\\Administrator' },
    source: { ip: '10.66.10.14', port: '49512' },
    destination: { ip: '10.66.10.15', port: '5985' },
    process: { name: 'wsmprovhost.exe' },
    winlog: { channel: 'Security', event_id: '4624', logon_type: '3', auth_package: 'NTLM' },
    message:
      'An account was successfully logged on. User: CORP\\Administrator Logon Type: 3 Source Network Address: 10.66.10.14 Process: wsmprovhost.exe Authentication: NTLM',
  });

  add(T('09:51:05'), {
    host: { name: 'WIN02', ip: '10.66.10.15' },
    event: { code: '1', action: 'process_create', module: 'sysmon', dataset: 'sysmon.events' },
    user: { name: 'CORP\\Administrator' },
    process: {
      name: 'powershell.exe',
      command_line: 'powershell.exe -NoProfile -Command Get-Content C:\\Users\\Administrator\\Desktop\\root.txt',
      parent: { name: 'wsmprovhost.exe' },
    },
    winlog: { channel: 'Microsoft-Windows-Sysmon/Operational', event_id: '1' },
    message:
      'Process Create: powershell.exe -NoProfile -Command Get-Content C:\\Users\\Administrator\\Desktop\\root.txt (parent wsmprovhost.exe)',
  });

  events.sort((a, b) => String(a['@timestamp']).localeCompare(String(b['@timestamp'])));
  events.forEach((event, index) => {
    event._id = 'evt-' + String(index + 1).padStart(4, '0');
    event._index = 'corp-logs-' + DAY.slice(0, 7).replace('-', '.');
  });
  return events;
}

const EVENTS = buildEvents();

const ALERT_DEFS = [
  {
    title: 'Unrestricted file upload followed by web shell execution',
    severity: 'critical',
    rule: 'Linux Web Shell Activity',
    timestamp: T('09:05:12'),
    host: 'WEB01',
    hostIp: '10.66.10.11',
    user: 'wwwdata',
    sourceIp: '10.66.10.5',
    destIp: '10.66.10.11',
    description:
      'A file was uploaded through the public document intake endpoint and immediately executed, spawning shell commands under the web service account.',
    query: 'host:WEB01 and shell.php',
    verdict: 'tp',
  },
  {
    title: 'Web service account executed writable backup script as webroot',
    severity: 'high',
    rule: 'Suspicious Sudo Privilege Escalation',
    timestamp: T('09:13:05'),
    host: 'WEB01',
    hostIp: '10.66.10.11',
    user: 'wwwdata',
    sourceIp: '10.66.10.11',
    destIp: '10.66.10.11',
    description:
      'The wwwdata account was modified and then used to run a backup script through sudo as the webroot account; the script was writable by wwwdata.',
    query: 'host:WEB01 and backup.sh',
    verdict: 'tp',
  },
  {
    title: 'SSH lateral movement from WEB01 to NIX01 and NIX02',
    severity: 'high',
    rule: 'Lateral Movement - SSH',
    timestamp: T('09:24:30'),
    host: 'NIX01',
    hostIp: '10.66.10.12',
    user: 'devops',
    sourceIp: '10.66.10.11',
    destIp: '10.66.10.12',
    description:
      'Successful SSH password logons for the devops account were observed from the web server to the development and email servers.',
    query: 'event.action:ssh_login_success and user:devops',
    verdict: 'tp',
  },
  {
    title: 'Repeated failed WinRM logons on WIN01 followed by successful logon',
    severity: 'high',
    rule: 'Brute Force Followed by Successful Logon',
    timestamp: T('09:37:02'),
    host: 'WIN01',
    hostIp: '10.66.10.14',
    user: 'CORP\\svc_deploy',
    sourceIp: '10.66.10.13',
    destIp: '10.66.10.14',
    description:
      'Twelve failed WinRM logons using the svc_deploy account were followed within minutes by a successful logon from the same source host.',
    query: 'host:WIN01 and user:svc_deploy',
    verdict: 'tp',
  },
  {
    title: 'Suspicious encoded PowerShell executed through WinRM',
    severity: 'high',
    rule: 'PowerShell Encoded Command',
    timestamp: T('09:38:15'),
    host: 'WIN01',
    hostIp: '10.66.10.14',
    user: 'CORP\\svc_deploy',
    sourceIp: '10.66.10.13',
    destIp: '10.66.10.14',
    description:
      'An encoded PowerShell command was launched by the WinRM host process under the service account shortly after logon.',
    query: 'host:WIN01 and cmd:*EncodedCommand*',
    verdict: 'tp',
  },
  {
    title: 'Scheduled task script modified by non-admin account',
    severity: 'high',
    rule: 'Scheduled Task Script Tampering',
    timestamp: T('09:40:22'),
    host: 'WIN01',
    hostIp: '10.66.10.14',
    user: 'CORP\\svc_deploy',
    sourceIp: '10.66.10.13',
    destIp: '10.66.10.14',
    description:
      'The script executed by a SYSTEM scheduled task was overwritten by a non-administrative service account and subsequently executed as SYSTEM.',
    query: 'host:WIN01 and maintenance.ps1',
    verdict: 'tp',
  },
  {
    title: 'SAM hive dumped by SYSTEM using reg.exe save',
    severity: 'critical',
    rule: 'Credential Dumping - SAM Hive Access',
    timestamp: T('09:40:46'),
    host: 'WIN01',
    hostIp: '10.66.10.14',
    user: 'NT AUTHORITY\\SYSTEM',
    sourceIp: '10.66.10.14',
    destIp: '10.66.10.14',
    description:
      'The Windows SAM registry hive was exported to disk by a SYSTEM process started from a modified scheduled task script.',
    query: 'host:WIN01 and process:reg.exe',
    verdict: 'tp',
  },
  {
    title: 'NTLM WinRM logon to WIN02 as Administrator from WIN01',
    severity: 'critical',
    rule: 'Lateral Movement - NTLM WinRM',
    timestamp: T('09:50:20'),
    host: 'WIN02',
    hostIp: '10.66.10.15',
    user: 'CORP\\Administrator',
    sourceIp: '10.66.10.14',
    destIp: '10.66.10.15',
    description:
      'The WIN02 management server accepted a network WinRM logon for the local Administrator account using NTLM from the compromised workstation.',
    query: 'host:WIN02 and event.code:4624 and user:Administrator',
    verdict: 'tp',
  },
  {
    title: 'Repeated failed WinRM logons on WIN02 from a single source',
    severity: 'medium',
    rule: 'Brute Force Detected',
    timestamp: T('08:05:10'),
    host: 'WIN02',
    hostIp: '10.66.10.15',
    user: 'CORP\\Administrator',
    sourceIp: '10.66.10.200',
    destIp: '10.66.10.15',
    description:
      'Ten failed authentication attempts against the WIN02 WinRM endpoint were observed from 10.66.10.200 within ten seconds.',
    query: 'host:WIN02 and event.code:4625',
    verdict: 'fp',
  },
  {
    title: 'Repeated SSH authentication failures on NIX01',
    severity: 'medium',
    rule: 'SSH Brute Force',
    timestamp: T('08:00:01'),
    host: 'NIX01',
    hostIp: '10.66.10.12',
    user: 'multiple',
    sourceIp: '10.66.10.200',
    destIp: '10.66.10.12',
    description:
      'Four SSH authentication failures for common usernames were recorded on NIX01 from a single source address.',
    query: 'host:NIX01 and event.action:ssh_login_failed',
    verdict: 'fp',
  },
  {
    title: 'Large outbound TLS transfer from WIN02 to backup server',
    severity: 'medium',
    rule: 'Anomalous Outbound Data Transfer',
    timestamp: T('02:00:04'),
    host: 'WIN02',
    hostIp: '10.66.10.15',
    user: 'NT AUTHORITY\\SYSTEM',
    sourceIp: '10.66.10.15',
    destIp: '10.66.10.30',
    description:
      'WIN02 opened a TLS session to 10.66.10.30:443 and transferred more than 4 GB in a single connection outside business hours.',
    query: 'host:WIN02 and destination.ip:10.66.10.30',
    verdict: 'fp',
  },
  {
    title: 'New scheduled task created on WIN02',
    severity: 'low',
    rule: 'Scheduled Task Creation',
    timestamp: T('07:30:00'),
    host: 'WIN02',
    hostIp: '10.66.10.15',
    user: 'CORP\\itadmin',
    sourceIp: '10.66.10.40',
    destIp: '10.66.10.15',
    description:
      'A new scheduled task was registered on WIN02 through WinRM from the IT management workstation.',
    query: 'host:WIN02 and event.code:4698',
    verdict: 'fp',
  },
  {
    title: 'Encoded PowerShell execution on WIN02',
    severity: 'medium',
    rule: 'PowerShell Encoded Command',
    timestamp: T('07:45:02'),
    host: 'WIN02',
    hostIp: '10.66.10.15',
    user: 'NT AUTHORITY\\SYSTEM',
    sourceIp: '10.66.10.15',
    destIp: '10.66.10.15',
    description:
      'An encoded PowerShell command was executed on WIN02 by a SYSTEM process started from the Windows task scheduler.',
    query: 'host:WIN02 and cmd:*EncodedCommand*',
    verdict: 'fp',
  },
];

const usedAlertIds = new Set();
const ALERTS = shuffle(ALERT_DEFS).map((def) => {
  let id;
  do {
    id = 'ALT-' + String(1000 + Math.floor(rng() * 9000));
  } while (usedAlertIds.has(id));
  usedAlertIds.add(id);
  return Object.assign({ id }, def);
});
const PUBLIC_ALERTS = ALERTS.map((alert) => {
  const copy = Object.assign({}, alert);
  delete copy.verdict;
  return copy;
});

// ---- Query engine (small KQL-like subset) ----
const FIELD_ALIASES = {
  host: 'host.name',
  hostname: 'host.name',
  host_ip: 'host.ip',
  ip: 'host.ip',
  user: 'user.name',
  username: 'user.name',
  process: 'process.name',
  parent: 'process.parent.name',
  cmd: 'process.command_line',
  command: 'process.command_line',
  command_line: 'process.command_line',
  source: 'source.ip',
  src: 'source.ip',
  src_ip: 'source.ip',
  destination: 'destination.ip',
  dest: 'destination.ip',
  dst: 'destination.ip',
  port: 'destination.port',
  code: 'event.code',
  event_id: 'event.code',
  eventid: 'event.code',
  'winlog.event_id': 'event.code',
  action: 'event.action',
  module: 'event.module',
  url: 'url.original',
  status: 'http.response.status_code',
  filename: 'file.name',
  'file.name': 'file.name',
};

function getPath(obj, dotted) {
  const parts = dotted.split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function lexQuery(input) {
  const tokens = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    while (i < n && /\s/.test(input[i])) i += 1;
    if (i >= n) break;
    const ch = input[i];
    if (ch === '(' || ch === ')') {
      tokens.push({ type: ch });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      i += 1;
      let s = '';
      while (i < n && input[i] !== q) {
        s += input[i];
        i += 1;
      }
      if (i < n) i += 1;
      tokens.push({ type: 'term', field: null, value: s });
      continue;
    }
    let word = '';
    while (i < n && !/[\s():]/.test(input[i]) && input[i] !== '"' && input[i] !== "'") {
      word += input[i];
      i += 1;
    }
    if (i < n && input[i] === ':') {
      i += 1;
      let value = '';
      if (i < n && (input[i] === '"' || input[i] === "'")) {
        const q = input[i];
        i += 1;
        while (i < n && input[i] !== q) {
          value += input[i];
          i += 1;
        }
        if (i < n) i += 1;
      } else {
        while (i < n && !/[\s()]/.test(input[i])) {
          value += input[i];
          i += 1;
        }
      }
      tokens.push({ type: 'term', field: word.toLowerCase(), value });
    } else if (word) {
      const low = word.toLowerCase();
      if (low === 'and' || low === 'or' || low === 'not') {
        tokens.push({ type: low });
      } else {
        tokens.push({ type: 'term', field: null, value: word });
      }
    } else {
      i += 1;
    }
  }
  return tokens;
}

function parseQuery(input) {
  const tokens = lexQuery(input || '');
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseOr() {
    let left = parseAnd();
    while (peek() && peek().type === 'or') {
      consume();
      left = { op: 'or', left, right: parseAnd() };
    }
    return left;
  }

  function parseAnd() {
    let left = parseNot();
    while (peek()) {
      const t = peek();
      if (t.type === 'or' || t.type === ')') break;
      if (t.type === 'and') consume();
      left = { op: 'and', left, right: parseNot() };
    }
    return left;
  }

  function parseNot() {
    if (peek() && peek().type === 'not') {
      consume();
      return { op: 'not', child: parseNot() };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = consume();
    if (!t) return { op: 'match_all' };
    if (t.type === '(') {
      const inner = parseOr();
      if (peek() && peek().type === ')') consume();
      return inner;
    }
    if (t.type === 'term') return { op: 'term', field: t.field, value: t.value };
    return { op: 'match_all' };
  }

  if (!tokens.length) return { op: 'match_all' };
  return parseOr();
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchTerm(event, field, rawValue) {
  const value = String(rawValue || '').toLowerCase();
  if (!value) return true;
  if (!field) {
    return JSON.stringify(event).toLowerCase().includes(value);
  }
  const mapped = FIELD_ALIASES[field] || field;
  const val = getPath(event, mapped);
  if (val === undefined || val === null) return false;
  const text = (typeof val === 'object' ? JSON.stringify(val) : String(val)).toLowerCase();
  if (value.includes('*')) {
    const re = new RegExp('^' + value.split('*').map(escapeRegExp).join('.*') + '$');
    return re.test(text);
  }
  return text.includes(value);
}

function evaluate(ast, event) {
  switch (ast.op) {
    case 'match_all':
      return true;
    case 'term':
      return matchTerm(event, ast.field, ast.value);
    case 'not':
      return !evaluate(ast.child, event);
    case 'and':
      return evaluate(ast.left, event) && evaluate(ast.right, event);
    case 'or':
      return evaluate(ast.left, event) || evaluate(ast.right, event);
    default:
      return false;
  }
}

function searchEvents(query) {
  const started = process.hrtime.bigint();
  const ast = parseQuery(query);
  const matched = EVENTS.filter((event) => evaluate(ast, event));
  const took = Number((process.hrtime.bigint() - started) / 1000000n);
  return { total: matched.length, took, events: matched };
}

// ---- Rate limiting for wrong closure attempts ----
const WRONG_WINDOW_MS = 10 * 60 * 1000;
const WRONG_LIMIT = 10;
const wrongAttempts = new Map();

function recentWrong(ip) {
  const now = Date.now();
  const arr = (wrongAttempts.get(ip) || []).filter((t) => now - t < WRONG_WINDOW_MS);
  if (arr.length) wrongAttempts.set(ip, arr);
  else wrongAttempts.delete(ip);
  return arr;
}

// ---- HTTP helpers ----
const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'application/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, type) {
  const body = Buffer.from(text);
  res.writeHead(status, {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function clientIp(req) {
  const raw = req.socket.remoteAddress || 'unknown';
  return raw.replace(/^::ffff:/, '');
}

function handleClose(req, res, ip) {
  readBody(req)
    .then((raw) => {
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch (err) {
        sendJson(res, 400, { ok: false, error: 'Invalid request body.' });
        return;
      }
      const verdicts = body && typeof body.verdicts === 'object' && body.verdicts ? body.verdicts : {};
      const wrong = recentWrong(ip);
      if (wrong.length >= WRONG_LIMIT) {
        sendJson(res, 429, {
          ok: false,
          rateLimited: true,
          error: 'Too many incorrect submissions. Wait a few minutes before trying again.',
        });
        return;
      }
      const answered = ALERTS.filter((a) => verdicts[a.id] === 'tp' || verdicts[a.id] === 'fp').length;
      if (answered < ALERTS.length) {
        sendJson(res, 400, {
          ok: false,
          error: 'Triage all ' + ALERTS.length + ' alerts before closing the investigation.',
          answered,
          total: ALERTS.length,
        });
        return;
      }
      let correct = 0;
      for (const alert of ALERTS) {
        if (verdicts[alert.id] === alert.verdict) correct += 1;
      }
      if (correct === ALERTS.length) {
        wrongAttempts.delete(ip);
        sendJson(res, 200, { ok: true, flag: LAB_FLAG, correctCount: correct, total: ALERTS.length });
        return;
      }
      wrong.push(Date.now());
      wrongAttempts.set(ip, wrong);
      sendJson(res, 200, { ok: false, correctCount: correct, total: ALERTS.length });
    })
    .catch(() => {
      try {
        sendJson(res, 400, { ok: false, error: 'Invalid request.' });
      } catch (err) {
        /* ignore */
      }
    });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  if (req.method === 'GET' && (pathname === '/healthz' || pathname === '/api/health')) {
    sendText(res, 200, 'ok');
    return;
  }
  if (req.method === 'GET' && pathname === '/api/bootstrap') {
    sendJson(res, 200, {
      ok: true,
      lab: {
        title: 'Asterion Corp SOC - Alert Validation',
        subtitle: 'SCJPT Phase 2 - Elastic SIEM triage console',
        host: 'siem.corp.internal',
      },
      alerts: PUBLIC_ALERTS,
      totalAlerts: PUBLIC_ALERTS.length,
      eventCount: EVENTS.length,
    });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/search') {
    const q = url.searchParams.get('q') || '';
    const result = searchEvents(q);
    sendJson(res, 200, {
      ok: true,
      query: q,
      total: result.total,
      took: result.took,
      events: result.events.slice(0, 200),
    });
    return;
  }
  if (req.method === 'POST' && pathname === '/api/close') {
    handleClose(req, res, clientIp(req));
    return;
  }
  if (req.method === 'GET' && STATIC_FILES[pathname]) {
    const entry = STATIC_FILES[pathname];
    fs.readFile(path.join(PUBLIC_DIR, entry.file), (err, data) => {
      if (err) {
        sendText(res, 404, 'Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': entry.type,
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });
    return;
  }
  sendJson(res, 404, { ok: false, error: 'Not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('scjpt-siem listening on 0.0.0.0:' + PORT);
});
