// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseEnv } from 'node:util';
import { createCode, createInvite, emailProblem, endSignIns } from './auth.js';
import { deploy, realMachine, rollback } from './deploy.js';
import { exportTeam } from './export.js';
import { AGREED_PEOPLE, ASK, pastFree } from './free-people.js';
import type { Mode } from './ctx.js';
import {
  GAVE_BACK,
  audit,
  getMeta,
  holdLock,
  openDb,
  openExisting,
  restoreFrom,
  ORG,
  setMeta,
  settings,
  transaction,
  userByEmail,
  type Db,
  type Row,
} from './db.js';
import { githubCli } from './github-admin.js';
import { githubEnv } from './github-app.js';
import { forgetAccount } from './accounts.js';
import { formerOwner } from './github-installations.js';
import { snapshot, UserError } from './lib.js';
import { startServer } from './main.js';
import { megabytes, storedBy } from './room.js';
import { signupSettings } from './signup.js';
import { ensureOrg, orgIsOpen, projectsFor, teamById, teamRole } from './teams.js';

const say = (text: string) => process.stdout.write(`${text}\n`);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function parse(args: string[]) {
  const values = new Map<string, string | true>();
  const words: string[] = [];
  const switches = ['admin', 'trust-proxy', 'owner', 'json', 'open-signup', 'remote', 'no-remote'];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith('--')) words.push(arg);
    else if (arg.includes('=')) values.set(arg.slice(2, arg.indexOf('=')), arg.split(/=(.*)/s)[1]!);
    else if (switches.includes(arg.slice(2)) || !args[i + 1] || args[i + 1]!.startsWith('--'))
      values.set(arg.slice(2), true);
    else values.set(arg.slice(2), args[++i]!);
  }
  const get = (key: string) => {
    const value = values.get(key);
    return typeof value === 'string' ? value : undefined;
  };
  return { words, names: [...values.keys()], has: (key: string) => values.has(key), get };
}
/** Every option any command reads, and `yes`, which older scripts pass. */
const OPTIONS = [
  ...['admin', 'assets', 'backup-to', 'cert', 'client-download', 'client-release', 'count', 'days'],
  ...['dir', 'env', 'health', 'help', 'home', 'host', 'install-url', 'ip-header', 'key', 'label'],
  ...[
    'mode',
    'name',
    'no-remote',
    'open-signup',
    'people',
    'port',
    'projects',
    'remote',
    'service',
  ],
  ...['socket-activation', 'to', 'trust-proxy', 'url', 'uses', 'yes'],
];
/** Where the server keeps its database: --dir, MYPI_SERVER_DIR, or ~/.local/share/mypi/server. */
export function serverDir(dir?: string, env: NodeJS.ProcessEnv = process.env) {
  const home = env.HOME ?? homedir();
  const data =
    env.MYPI_DATA_DIR ?? join(env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'mypi');
  return resolve(dir ?? env.MYPI_SERVER_DIR ?? join(data, 'server'));
}
const loopback = (host: string) => ['127.0.0.1', 'localhost', '::1'].includes(host);
/** The port to listen on: a whole number from 1 to 65535, 8420 when none is given (`--port`, else `PORT`). */
export function portOf(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 8420;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new UserError(
      `The port is a whole number from 1 to 65535, not "${value}".`,
      'Start with --port 8420, or another number.',
    );
  return port;
}
/** Why the server could not listen, in words a person acts on; any other error as it is. */
export function listenProblem(error: unknown, host: string, port: number): unknown {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'EADDRINUSE')
    return new UserError(
      `Port ${port} is in use.`,
      'Stop what uses it, or start with --port and another number.',
    );
  if (code === 'EACCES')
    return new UserError(
      `This user may not listen on port ${port}.`,
      'Start with --port 1024 or higher, behind your HTTPS proxy.',
    );
  if (code === 'EADDRNOTAVAIL')
    return new UserError(
      `${host} is not an address of this machine.`,
      'Start with --host 127.0.0.1, or 0.0.0.0 for every address.',
    );
  return error;
}
/** Whether this is a server for one organisation: everyone is in its team, and nobody has a private workspace. */
const ownServer = (db: Db) => getMeta<Mode>(db, 'mode') !== 'cloud' && !!teamById(db, ORG);
const savedUrl = (db: Db, program: string) => {
  const url = settings(db).url;
  if (!url)
    throw new UserError(
      'The server does not know its address yet.',
      `Start it once with \`${program} start --url https://NAME\`, or pass --url here.`,
    );
  return url;
};
function inviteLine(db: Db, base: string, admin: boolean, days?: number) {
  ensureOrg(db);
  const invite = createInvite(db, { admin, by: null, days });
  const link = `${base}/i/${invite.token}`;
  const until = new Date(invite.expires).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return `${link}\n  Single use, valid until ${until}. Join with: mypi team join ${link}`;
}
export interface CliOptions {
  /** The program's name in messages: `mypi-cloud`, `mypi-team`. */
  program?: string;
  /** The mode when neither --mode nor the data says otherwise. */
  mode?: Mode;
  /** The built dashboard to serve at /app. */
  assets?: string;
  /** Ask the person at the terminal for a line (default: read it from the terminal). */
  ask?: (question: string) => Promise<string>;
}
/** One line typed at the terminal; empty when the input ends first. */
const askLine = (question: string) =>
  new Promise<string>((done) => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    terminal.once('close', () => done(''));
    terminal.question(question, (answer) => {
      done(answer);
      terminal.close();
    });
  });
/** The server's command line: start, codes, invite, users, teams, backup. */
export async function serverCli(args: string[], cli: CliOptions = {}) {
  const program = cli.program ?? 'mypi-cloud';
  const flags = parse(args);
  const [sub = 'help', action, email] = flags.words;
  const strange = flags.names.find((name) => !OPTIONS.includes(name));
  // A typing mistake must not pass in silence: `--backupto` meant no second copy, and nobody knew.
  if (strange)
    throw new UserError(`There is no option --${strange}.`, `\`${program} help\` lists them all.`);
  const dir = serverDir(flags.get('dir'));
  if (sub === 'start') {
    // A stop asked for while starting (a migration can take a moment) is kept and done once up.
    let running: { close(): Promise<void> } | null = null;
    let stopping = false;
    const stop = () => {
      stopping = true;
      if (running) void running.close().then(() => process.exit(0));
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    // Socket activation: systemd holds the port and hands it over, so a restart refuses nothing.
    let fd: number | undefined;
    if (flags.has('socket-activation')) {
      if (Number(process.env.LISTEN_PID) !== process.pid || Number(process.env.LISTEN_FDS) < 1)
        throw new UserError(
          '--socket-activation needs the socket from systemd (LISTEN_FDS).',
          'Start it through its socket unit, or leave the flag out to listen on --port.',
        );
      fd = 3;
      for (const name of ['LISTEN_PID', 'LISTEN_FDS', 'LISTEN_FDNAMES']) delete process.env[name];
    }
    // Work in the background that fails is written down, and does not stop the server (0.35.3).
    process.on('unhandledRejection', (error) =>
      process.stderr.write(`mypi server: ${String((error as Error)?.stack ?? error)}\n`),
    );
    const behindProxy = fd !== undefined || flags.has('trust-proxy') || !!flags.get('ip-header');
    const host = flags.get('host') ?? process.env.MYPI_SERVER_HOST ?? '127.0.0.1';
    const port = portOf(flags.get('port') ?? process.env.PORT);
    // The folder's lock comes first: no upgrade of data another server is using.
    const lock = holdLock(dir);
    if (!lock)
      throw new UserError(
        'Another server is using this data folder.',
        'Stop it first, or start this one with another --dir.',
      );
    // A server keeps the mode it was first started in: its data is shaped by it.
    const probe = openDb(dir);
    const stored = getMeta<Mode>(probe, 'mode');
    const mode = (flags.get('mode') ??
      stored ??
      process.env.MYPI_SERVER_MODE ??
      cli.mode ??
      'team') as Mode;
    if (mode !== 'team' && mode !== 'cloud') throw new UserError('--mode is "cloud" or "team".');
    if (stored && stored !== mode)
      throw new UserError(
        `This server's data was made in ${stored} mode.`,
        'Start it in that mode, or use another --dir for a new server.',
      );
    const agreed = flags.get('people') ?? process.env.MYPI_TEAM_PEOPLE;
    if (agreed) {
      const people = AGREED_PEOPLE.read(agreed);
      if (typeof people === 'string') throw new UserError(people, `For an agreement: ${ASK}`);
      if (mode === 'cloud') throw new UserError('--people is for a server in team mode.');
      setMeta(probe, AGREED_PEOPLE.key, people);
    }
    const who = flags.get('projects') ?? (process.env.MYPI_TEAM_PROJECTS || undefined);
    if (who !== undefined && who !== 'team' && who !== 'invited')
      throw new UserError(
        '--projects is "team" (everyone sees each project) or "invited" (who was invited to it).',
      );
    if (who && mode === 'cloud') throw new UserError('--projects is for a server in team mode.');
    if (mode === 'team') {
      const problem = projectsFor(probe, who);
      if (problem) throw new UserError(problem);
    }
    setMeta(probe, 'mode', mode);
    const savedAddress = settings(probe).url;
    probe.close();
    const github =
      process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
        ? { id: process.env.GITHUB_CLIENT_ID, secret: process.env.GITHUB_CLIENT_SECRET }
        : undefined;
    const server = await startServer({
      dir,
      host,
      port,
      mode,
      url: flags.get('url') ?? (savedAddress || undefined),
      name: flags.get('name'),
      cert: flags.get('cert'),
      key: flags.get('key'),
      trustProxy: flags.has('trust-proxy'),
      ipHeader: flags.get('ip-header') ?? process.env.MYPI_SERVER_IP_HEADER,
      // Only what a new server starts with: from then on it is a setting on the Operator page.
      signup: flags.has('open-signup') ? 'open' : 'code',
      github,
      // The MyPi GitHub App's settings, when the environment has them (they win over its files).
      githubEnv: githubEnv(process.env),
      assets: flags.get('assets') ?? process.env.MYPI_SERVER_ASSETS ?? cli.assets,
      installUrl: flags.get('install-url') ?? (process.env.MYPI_SERVER_INSTALL_URL || undefined),
      clientRelease:
        flags.get('client-release') ?? (process.env.MYPI_SERVER_CLIENT_RELEASE || undefined),
      clientDownload: flags.get('client-download'),
      backupTo: (flags.get('backup-to') ?? process.env.MYPI_SERVER_BACKUP_TO ?? '')
        .split(',')
        .filter(Boolean)
        .map((path) => resolve(path)),
      alertUrl: process.env.MYPI_ALERT_URL || undefined,
      fd,
      lock,
      // Remote use: on in cloud mode, off for a team server unless asked for.
      remote: flags.has('no-remote')
        ? false
        : flags.has('remote') || process.env.MYPI_SERVER_REMOTE === 'on'
          ? true
          : process.env.MYPI_SERVER_REMOTE === 'off'
            ? false
            : mode === 'cloud',
      announce: 1_000,
      // Longer than a proxy's idle time (cloudflared keeps connections for 90 s).
      keepAlive: behindProxy ? 95_000 : undefined,
    }).catch((error: unknown) => {
      throw listenProblem(error, host, port);
    });
    running = server;
    const { db } = server.ctx;
    const base =
      settings(db).url ||
      server.url.replace('127.0.0.1', loopback(host) ? '127.0.0.1' : hostname());
    say(`${settings(db).name} is running at ${base} in ${mode} mode (data in ${dir}).`);
    const at = URL.parse(base);
    if (at?.protocol === 'http:' && !loopback(at.hostname.replace(/^\[|\]$/g, '')))
      say(
        'This address is plain http: sign-ins and notes would cross the network in plain text, and the MyPi app refuses it. Put HTTPS in front.',
      );
    if (mode === 'cloud' && server.ctx.github) say('Sign in with GitHub is on.');
    else if (server.ctx.githubProblem)
      say(`Sign in with GitHub is off. ${server.ctx.githubProblem}`);
    if (server.ctx.githubApp) say(`The GitHub App ${server.ctx.githubApp.name} is set.`);
    else if (server.ctx.githubSetup.problem)
      say(`The GitHub App is off. ${server.ctx.githubSetup.problem}`);
    const users = Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n);
    if (!users && mode === 'team')
      say(`\nCreate the first account (you become the owner):\n  ${inviteLine(db, base, true)}`);
    if (mode === 'team') sayPastFree(db);
    if (!users && mode === 'cloud')
      say(
        `\nNo accounts yet. Make a beta code with \`${program} codes new\`, sign up at ${base}/signup,\nthen make yourself an operator: \`${program} users operator EMAIL\`.`,
      );
    if (stopping) stop();
    // The daily copy: once the server answers, and only when today's is missing.
    setTimeout(() => void server.backup(true), 1_000).unref();
    return new Promise<never>(() => {});
  }
  if (sub === 'deploy' || sub === 'rollback') {
    if (process.getuid?.() === 0)
      throw new UserError(`Run ${program} ${sub} as the user that runs the service, not as root.`);
    if (!process.env.XDG_RUNTIME_DIR)
      throw new UserError(
        'systemctl --user needs XDG_RUNTIME_DIR.',
        'Run it from a login shell, or set XDG_RUNTIME_DIR=/run/user/$(id -u).',
      );
    // The service's own settings say where things are, so the command needs no flags. A flag wins.
    const envFile = resolve(flags.get('env') ?? join(homedir(), '.config', 'mypi-cloud.env'));
    const env = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
    const data = flags.get('dir') ? dir : env.MYPI_CLOUD_DATA ? resolve(env.MYPI_CLOUD_DATA) : null;
    if (!data)
      throw new UserError(
        'Which data folder? Pass --dir DATA, or set MYPI_CLOUD_DATA in the env file.',
      );
    const home = resolve(
      flags.get('home') ??
        (env.MYPI_CLOUD_HOME ? dirname(env.MYPI_CLOUD_HOME) : join(homedir(), 'mypi-cloud')),
    );
    const service = flags.get('service') ?? 'mypi-cloud';
    const machine = realMachine(
      flags.get('health') ?? `http://127.0.0.1:${env.MYPI_CLOUD_PORT ?? '8420'}/health`,
    );
    const options = { home, data, service, say };
    if (sub === 'rollback') {
      const done = await rollback(machine, options);
      return say(
        `Back on ${done.version}.${done.restored ? ` The data was restored from ${done.restored}.` : ''}`,
      );
    }
    if (!action)
      throw new UserError(
        `Usage: ${program} deploy ARCHIVE [--env FILE] [--dir DATA] [--home DIR] [--service NAME] [--health URL]`,
      );
    const done = await deploy(machine, resolve(action), options);
    if (done.rolledBack) process.exitCode = 1;
    return;
  }
  // Help, or a word this program does not know: say what exists. No database is opened for that.
  if (sub === 'restore') {
    if (!action)
      throw new UserError(
        `Usage: ${program} restore NAME --dir DIR`,
        `\`${program} backups --dir DIR\` lists the copies.`,
      );
    const copy = existsSync(action) ? resolve(action) : join(dir, 'backups', action);
    if (!existsSync(copy)) throw new UserError(`No copy named ${action}.`);
    const done = restoreFrom(dir, copy);
    return say(
      [
        `Restored ${dir} from ${copy}.`,
        done.aside ? `The data from before is kept in ${done.aside}.` : '',
        ...(done.gaveBack
          ? [...GAVE_BACK, `The reason: ${done.gaveBack}`]
          : ['Whoever was signed out, removed or deleted since the copy still is.']),
        'Computers on MyPi 0.16 or newer pull everything again and send what the copy lacks.',
        'Older ones keep their own changes from after the copy; those stay on their computers.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  if (!COMMANDS.includes(sub)) return say(help(program));
  // Admin commands work on a server that exists. They never create a database or upgrade one.
  const db = openExisting(dir);
  if (db === 'missing')
    throw new UserError(
      `There is no server data in ${dir}.`,
      `Start the server once with \`${program} start\`, or name its folder with --dir DIR.`,
    );
  if (db === 'old')
    throw new UserError(
      `The data in ${dir} is from an older version.`,
      `Starting the server upgrades it and keeps a copy: \`${program} start --dir ${dir}\`.`,
    );
  try {
    if (flags.get('url')) setMeta(db, 'url', flags.get('url')!.replace(/\/+$/, ''));
    if (sub === 'invite') {
      const days = Number(flags.get('days') ?? 3);
      say(
        `${flags.has('admin') ? 'Admin invite' : 'Team invite'} (${orgIsOpen(teamById(db, ORG)) ? 'whoever joins sees every project of the team' : 'whoever joins sees the projects they are invited to'}):\n  ${inviteLine(db, savedUrl(db, program), flags.has('admin'), days)}`,
      );
      return sayPastFree(db, 1);
    }
    if (sub === 'codes') return codes(db, flags, action ?? 'list', program);
    if (sub === 'teams') {
      if (action !== 'export') return teams(db);
      const to = flags.get('to');
      if (!email || !to)
        throw new UserError(
          `Usage: ${program} teams export ADDRESS --to FOLDER`,
          `\`${program} teams\` lists the addresses.`,
        );
      const done = exportTeam(db, email, resolve(to));
      return say(
        [
          `Exported ${done.name} to ${done.dir}: ${count(done.people, 'person', 'people')}, ${count(done.projects, 'project')}${done.handbook ? ' and the team handbook' : ''}, ${count(done.records, 'record')}.`,
          'Only this team is in it. Passwords, sign-ins and invites are not.',
          'Everyone keeps the projects they see today. New ones there are for whoever is invited to them,',
          'unless you start it with `--projects team`.',
          '',
          'On the new server:',
          `  mypi-team start --dir ${done.dir} --url https://NAME`,
          '  mypi-team users reset EMAIL     (a link to set a password; one per person)',
          `Owners: ${done.owners.join(', ') || 'none'}`,
          '',
          'Then each person moves their computer:',
          '  mypi logout',
          '  mypi team login https://NAME',
        ].join('\n'),
      );
    }
    if (sub === 'backups') {
      const folder = join(dir, 'backups');
      const names = existsSync(folder)
        ? readdirSync(folder)
            .filter((n) => /^server-.*\.sqlite$/.test(n))
            .sort()
            .reverse()
        : [];
      if (!names.length) return say('No copies yet.');
      for (const name of names) {
        const stats = statSync(join(folder, name));
        say(
          `${new Date(stats.mtimeMs).toISOString().slice(0, 16).replace('T', ' ')} UTC  ${(stats.size / 1e6).toFixed(1).padStart(6)} MB  ${name}`,
        );
      }
      return;
    }
    if (sub === 'backup') {
      const path = await snapshot(
        db,
        resolve(flags.get('to') ?? join(dir, 'backups')),
        14,
        'server',
        true,
        true,
      );
      return say(`Backed up to ${path}`);
    }
    if (sub === 'users') return users(db, action ?? 'list', email, program, flags.words[3]);
    if (sub === 'github')
      return await githubCli({
        db,
        dir,
        action: action ?? 'status',
        program,
        env: githubEnv(process.env),
        say,
        ask: cli.ask ?? askLine,
      });
  } finally {
    db.close();
  }
}
const COMMANDS = ['invite', 'codes', 'teams', 'backup', 'backups', 'users', 'github'];
/** Help for the server of one's own (0.35.5): what its owner needs, without what runs MyPi Cloud. */
const ownHelp = (program: string) =>
  [
    `${program} start --url https://NAME        start the server; it runs until you press Ctrl+C`,
    '    --name NAME                         what your team is called here',
    '    --port 8420, --host 127.0.0.1       where it listens',
    '    --trust-proxy                       behind a reverse proxy (Caddy, nginx)',
    '    --ip-header NAME                    a header of that proxy with the caller’s address',
    '    --cert FILE --key FILE              HTTPS without a proxy',
    '    --projects team|invited             who sees a shared project: the whole team (a new server), or who was invited',
    '    --backup-to DIR                     a second copy each day, on another disk; several with commas',
    '    --people N                          how many people your agreement is for',
    '    --remote                            let people use their own computers from the dashboard',
    '    --install-url URL                   your own copy of the app’s installer',
    `${program} invite [--days N] [--admin]     a link into the team, for one person`,
    `${program} users                           who has an account, and what they are here`,
    `${program} users reset EMAIL               a link to set a new password`,
    `${program} users disable|enable EMAIL      sign someone out everywhere, or let them in again`,
    `${program} users owner|member EMAIL        make someone an owner, or a member again`,
    `${program} users operator|unoperator EMAIL let someone set up GitHub in the dashboard, or no longer`,
    `${program} users email OLD NEW             another address for an account`,
    `${program} users delete EMAIL              delete an account; what they shared stays`,
    `${program} backup [--to DIR]               a copy now, beside the daily ones`,
    `${program} backups                         the copies there are`,
    `${program} restore NAME                    put a copy back (stop the server first)`,
    `${program} github [status|forget]          the MyPi GitHub App`,
    '',
    'Every command takes --dir DIR, the folder with the data. `start` says which one it uses.',
  ].join('\n');
const help = (program: string) => (program === 'mypi-team' ? ownHelp(program) : cloudHelp(program));
const cloudHelp = (program: string) =>
  [
    `${program} start [--mode cloud|team] [--url URL] [--port 8420] [--host 127.0.0.1] [--name NAME]`,
    '          [--socket-activation]   (listen on the socket systemd hands over)',
    '          [--dir DIR] [--trust-proxy] [--ip-header NAME] [--cert FILE --key FILE]',
    '          [--assets DIR] [--backup-to DIR] [--open-signup] [--install-url URL] [--client-release FILE]',
    '          [--remote | --no-remote] [--people N]   (N: how many people your agreement is for)',
    '          [--projects team|invited]   (who sees a shared project: everyone, or who was invited to it)',
    `${program} codes [new] [--uses N] [--count N] [--label TEXT] [--days N]`,
    `${program} invite [--admin] [--days N]            (team mode)`,
    `${program} users [list|disable|enable|operator|unoperator|admin|unadmin|reset|delete] [EMAIL]`,
    `${program} users email OLD NEW             (another address for one account)`,
    `${program} teams`,
    `${program} teams export ADDRESS --to FOLDER   (one team, as a folder the team edition opens)`,
    `${program} backup [--to DIR]`,
    `${program} backups                             (the copies: daily, before upgrades, before restores)`,
    `${program} restore NAME                        (only with the server stopped)`,
    `${program} deploy ARCHIVE      (settings from ~/.config/mypi-cloud.env; --env, --dir, --home, --service, --health)`,
    `${program} rollback            (back to the release before; same settings as deploy)`,
    `${program} github [status|forget]   (the MyPi GitHub App; the Operator page creates it)`,
    '',
    'Sign in with GitHub: paste its two keys on the Operator page, or set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.',
    'Who may sign up is a setting on the Operator page. --open-signup is what a new server starts with.',
    'The MyPi GitHub App from the environment: the settings that start with MYPI_GITHUB_APP_.',
  ].join('\n');
function codes(db: Db, flags: ReturnType<typeof parse>, action: string, program: string) {
  if (action === 'new') {
    const count = Math.min(100, Math.max(1, Number(flags.get('count') ?? 1)));
    const days = flags.get('days');
    for (let i = 0; i < count; i++)
      say(
        createCode(db, {
          uses: Number(flags.get('uses') ?? 1),
          ...(flags.get('label') ? { label: flags.get('label')! } : {}),
          ...(days ? { days: Number(days) } : {}),
        }),
      );
    if (getMeta<Mode>(db, 'mode') === 'cloud' && signupSettings(db).who === 'closed')
      say(
        'New accounts are closed, so a code works only once you change that on the Operator page.',
      );
    return;
  }
  const rows = db
    .prepare('SELECT label, max_uses, uses, created, expires FROM codes ORDER BY created DESC')
    .all() as Row[];
  if (!rows.length) return say(`No beta codes yet. Make one with \`${program} codes new\`.`);
  // Codes are stored as hashes, so a code is shown only when it is made.
  for (const c of rows)
    say(
      `${new Date(Number(c.created)).toISOString().slice(0, 10)}  used ${String(c.uses)} of ${String(c.max_uses)}  ${String(c.label)}`,
    );
}
function teams(db: Db) {
  const rows = db
    .prepare(
      `SELECT t.name, t.slug, t.personal,
         (SELECT COUNT(*) FROM team_members m WHERE m.team = t.id) AS people,
         (SELECT COUNT(*) FROM projects p WHERE p.team = t.id) AS projects
       FROM teams t ORDER BY t.personal, t.name COLLATE NOCASE`,
    )
    .all() as Row[];
  const shared = rows.filter((t) => !t.personal);
  for (const t of shared)
    say(
      `${String(t.name).padEnd(28)} ${String(t.slug).padEnd(24)} ${String(t.people)} people, ${String(t.projects)} projects`,
    );
  say(`${shared.length} teams, ${rows.length - shared.length} private workspaces.`);
}
/** More people than a server of one's own is free for: a line after what was asked. `coming` as there. */
function sayPastFree(db: Db, coming = 0) {
  const line = getMeta<Mode>(db, 'mode') === 'cloud' ? null : pastFree(db, coming);
  if (line) say(`\n${line.title}. ${line.detail}`);
}
function users(
  db: Db,
  action: string,
  email: string | undefined,
  program: string,
  next: string | undefined,
) {
  if (action === 'list') {
    const rows = db.prepare('SELECT * FROM users ORDER BY created').all() as Row[];
    if (!rows.length) return say('No accounts yet.');
    const org = ownServer(db);
    for (const u of rows) {
      const stored = storedBy(db, String(u.id));
      // On a server for one organisation, what they are in its team: the same word as on the dashboard.
      const role = org ? (teamRole(db, ORG, String(u.id)) ?? 'not in the team') : '';
      const about = [
        org ? role : u.admin ? 'admin' : '',
        u.operator ? 'operator' : '',
        u.disabled ? 'disabled' : '',
        stored > 1_000_000 ? `stores ${megabytes(stored)}` : '',
      ];
      say(
        `${String(u.name).padEnd(24)} ${String(u.email).padEnd(32)} ${about.filter(Boolean).join(', ')}`,
      );
    }
    return sayPastFree(db);
  }
  const user = email ? userByEmail(db, email) : undefined;
  if (!user)
    throw new UserError(`No account with the email "${email ?? ''}".`, `See \`${program} users\`.`);
  const id = String(user.id);
  const set = (sql: string) => db.prepare(sql).run(id);
  switch (action) {
    case 'disable':
      set('UPDATE users SET disabled = 1 WHERE id = ?');
      endSignIns(db, id);
      audit(db, null, 'user.disable', { target: id });
      return say(`${String(user.name)} is signed out everywhere and can't sign in.`);
    case 'enable':
      set('UPDATE users SET disabled = 0, failures = 0, locked_until = 0 WHERE id = ?');
      return say(`${String(user.name)} can sign in again.`);
    case 'operator':
    case 'unoperator':
      set(`UPDATE users SET operator = ${action === 'operator' ? 1 : 0} WHERE id = ?`);
      audit(db, null, `user.${action}`, { target: id });
      return say(
        `${String(user.name)} is ${action === 'operator' ? 'now' : 'no longer'} an operator.`,
      );
    case 'owner':
    case 'member':
      return users(db, action === 'owner' ? 'admin' : 'unadmin', email, program, next);
    case 'admin':
    case 'unadmin':
      set(`UPDATE users SET admin = ${action === 'admin' ? 1 : 0} WHERE id = ?`);
      transaction(db, () => {
        db.prepare('UPDATE team_members SET role = ? WHERE team = ? AND user = ?').run(
          action === 'admin' ? 'owner' : 'member',
          ORG,
          id,
        );
        // No longer an owner: what they showed of GitHub leaves the lists (0.33).
        formerOwner(db, ORG, id);
        // As on the dashboard. A restore reads there who is no admin any more (0.35).
        const role = action === 'admin' ? 'owner' : 'member';
        audit(db, null, 'team.role', { target: ORG, detail: { user: id, role } });
      });
      return say(
        `${String(user.name)} is ${action === 'admin' ? 'now' : 'no longer'} an ${ownServer(db) ? 'owner' : 'admin'}.`,
      );
    case 'email': {
      // For an address that is somebody else's: nobody can check one that was typed (signup.ts).
      const address = next?.trim() ?? '';
      const problem = emailProblem(address);
      if (problem)
        throw new UserError(problem, `Use \`${program} users email ${String(user.email)} NEW\`.`);
      if (userByEmail(db, address)) throw new UserError(`${address} is another account's already.`);
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run(address, id);
      audit(db, null, 'user.email', { target: id });
      return say(`${String(user.name)} signs in as ${address} from now on.`);
    }
    case 'reset': {
      const invite = createInvite(db, { kind: 'reset', user: id, by: null, days: 1 });
      return say(
        `Send this link to ${String(user.name)} to set a new password (valid one day):\n  ${savedUrl(db, program)}/i/${invite.token}`,
      );
    }
    case 'delete':
      transaction(db, () => forgetAccount(db, id));
      return say(
        `Deleted the account${ownServer(db) ? '' : ' and its private workspace'}. Notes they shared with a team stay, shown as "Former member".`,
      );
  }
  throw new UserError(
    `Unknown action "${action}".`,
    'Use list, disable, enable, owner, member, operator, unoperator, email, reset or delete.',
  );
}
