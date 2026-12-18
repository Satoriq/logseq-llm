import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppServerTurn, isolatedHome } from '../src/providers/codex-cli-provider/app-server.ts';
import type { CodexEvent } from '../src/providers/codex-cli-provider/types.ts';

const fake = String.raw`#!/usr/bin/env node
const {createInterface}=require('node:readline');
const threadId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',turnId='active';
const send=(x)=>console.log(JSON.stringify(x));
const event=(method,params)=>send({method,params:{threadId,turnId,...params}});
const mode=process.env.MODE;
for(const flag of ['app-server','--stdio','shell_tool','plugins','apps','hooks'])if(!process.argv.includes(flag))process.exit(1);
if(process.argv.includes('private message'))process.exit(1);
createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 if(method==='initialize')send({id,result:{}});
 if(method==='thread/start')send({id,result:{thread:{id:threadId},approvalPolicy:'never',instructionSources:[],activePermissionProfile:{id:'logseq'},sandbox:{type:'readOnly',networkAccess:mode==='unsafe'}}});
 if(method==='turn/start'){
   if(params.input[0].text!=='private message')process.exit(1);
   send({id,result:{turn:{id:turnId}}});
   if(mode==='blocked')return event('item/started',{item:{type:'commandExecution'}});
   if(mode==='foreign')return event('item/started',{item:{type:'mcpToolCall',server:'other',tool:'read'}});
   event('item/agentMessage/delta',{itemId:'a',delta:'first'});
 }
 if(method==='turn/steer'){
   if(params.expectedTurnId!==turnId||params.threadId!==threadId||params.input[0].text!=='short')process.exit(1);
   send({id,result:{turnId}});
   event('item/agentMessage/delta',{itemId:'a',delta:' second'});
   event('turn/completed',{turn:{id:turnId,status:'completed'}});
 }
});
`;

test(
  'App Server isolates config, streams snapshots, checks steering and rejects unsafe turns',
  { skip: process.platform === 'win32' },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'lsai-app-'));
    try {
      assert.equal(await isolatedHome(root, { CODEX_HOME: root }), null);
      await writeFile(join(root, 'auth.json'), '{}');
      await writeFile(join(root, 'config.toml'), 'untrusted');
      const home = await isolatedHome(root, { CODEX_HOME: root });
      assert.ok(home);
      assert.deepEqual((await readdir(home)).sort(), ['auth.json', 'sessions']);
      const binaryPath = join(root, 'server.cjs');
      await writeFile(binaryPath, fake, { mode: 0o700 });
      for (const mode of ['ok', 'unsafe', 'blocked', 'foreign']) {
        const server: AppServerTurn = new AppServerTurn(
          {
            binaryPath,
            cwd: root,
            name: 'codex',
            environment: { PATH: process.env.PATH, MODE: mode, CODEX_HOME: home },
            input: 'private message',
            signal: AbortSignal.timeout(5000),
            maxStderrCharacters: 200,
          },
          {
            bridgeUrl: 'http://127.0.0.1',
            allowedTools: ['read'],
            model: 'default',
            effort: 'auto',
            web: false,
            systemPromptFile: 'test',
          },
        );
        const events: CodexEvent[] = [];
        let accepted: Promise<boolean> | undefined;
        await server.run((event) => {
          events.push(event);
          if (event.type === 'item.updated' && !accepted) accepted = server.steer('short');
        });
        if (mode === 'ok') {
          assert.equal(server.failure, null);
          assert.equal(await accepted, true);
          assert.deepEqual(
            events.map((e) => e.item?.text ?? e.type),
            ['thread.started', 'first', 'first second', 'turn.completed'],
          );
        } else {
          assert.match(server.failure ?? '', /privacy profile|unsupported action|Unapproved/);
          assert.equal(events.length, mode === 'unsafe' ? 0 : 1);
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
