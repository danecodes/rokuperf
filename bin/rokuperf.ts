#!/usr/bin/env node

import { Command } from 'commander';
import { EcpClient } from '../src/ecp.js';
import { RokuperfServer } from '../src/server.js';

const program = new Command();

program
  .name('rokuperf')
  .description('CLI profiling tool for Roku channels')
  .version('0.1.0')
  .option('--load <path>', 'Path to .zip to sideload before starting')
  .option('--device <ip>', 'Device IP', process.env['ROKU_DEVICE_IP'] ?? '192.168.0.30')
  .option('--port <n>', 'Local server port', '4080')
  .option('--no-open', "Don't auto-open browser")
  .option('--poll-ui <ms>', 'SceneGraph poll interval (ms)', '2000')
  .option('--poll-fast <ms>', 'Fast poll interval (ms)', '500')
  .option('--dev-password <pw>', 'Roku dev password', process.env['ROKU_DEV_PASSWORD'] ?? 'rokudev')
  .action(async (opts) => {
    const deviceIp = opts.device as string;
    const port = parseInt(opts.port as string, 10);
    const pollUiMs = parseInt(opts.pollUi as string, 10);
    const pollFastMs = parseInt(opts.pollFast as string, 10);
    const devPassword = opts.devPassword as string;
    const shouldOpen = opts.open !== false;

    console.log(`[rokuperf] Connecting to Roku device at ${deviceIp}...`);

    // Create ECP client
    const ecp = new EcpClient({
      deviceIp,
      devPassword,
      timeout: 3000,
    });

    // Validate device is reachable
    try {
      await ecp.getDeviceInfo();
    } catch (e) {
      console.error(`[rokuperf] Device unreachable at ${deviceIp}: ${(e as Error).message}`);
      process.exit(1);
    }

    // Sideload if requested
    if (opts.load) {
      const zipPath = opts.load as string;
      console.log(`[rokuperf] Sideloading ${zipPath}...`);
      try {
        await ecp.sideload(zipPath);
        console.log('[rokuperf] Sideload complete');
      } catch (e) {
        console.error(`[rokuperf] Sideload failed: ${(e as Error).message}`);
        process.exit(1);
      }
    }

    // Start server
    const server = new RokuperfServer({
      port,
      ecp,
      pollUiMs,
      pollFastMs,
    });

    try {
      await server.start(port);
    } catch (e) {
      console.error(`[rokuperf] Server failed to start: ${(e as Error).message}`);
      process.exit(1);
    }

    console.log(`[rokuperf] Running at http://localhost:${port}`);

    // Open browser
    if (shouldOpen) {
      try {
        const open = await import('open');
        await open.default(`http://localhost:${port}`);
      } catch {
        // Silently fail if can't open browser
      }
    }

    // Handle shutdown
    const shutdown = () => {
      console.log('\n[rokuperf] Shutting down...');
      server.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });

program.parse();
