import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Sideload a .zip file to a Roku device via multipart POST to :8080/plugin_install.
 * Uses HTTP Basic Auth with username "rokudev" and the provided dev password.
 */
export async function sideload(
  deviceIp: string,
  zipPath: string,
  devPassword: string,
): Promise<void> {
  const resolvedPath = path.resolve(zipPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Sideload zip not found: ${resolvedPath}`);
  }

  const fileBuffer = fs.readFileSync(resolvedPath);
  const fileName = path.basename(resolvedPath);

  // Build multipart form data
  const boundary = `----rokuperf-${Date.now()}`;
  const parts: Buffer[] = [];

  // mysubmit field (required by Roku sideload endpoint)
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="mysubmit"\r\n\r\nInstall\r\n`,
    ),
  );

  // archive field — the zip file
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="archive"; filename="${fileName}"\r\nContent-Type: application/zip\r\n\r\n`,
    ),
  );
  parts.push(fileBuffer);
  parts.push(Buffer.from('\r\n'));

  // Close boundary
  parts.push(Buffer.from(`--${boundary}--\r\n`));

  const body = Buffer.concat(parts);

  const auth = Buffer.from(`rokudev:${devPassword}`).toString('base64');

  const url = `http://${deviceIp}:8080/plugin_install`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Authorization': `Basic ${auth}`,
    },
    body,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Sideload failed: ${res.status} ${res.statusText}${text ? ` — ${text}` : ''}`);
  }

  // Check response for success indicators
  const responseText = await res.text();
  if (responseText.includes('Failure') || responseText.includes('failed')) {
    throw new Error(`Sideload reported failure: ${responseText.slice(0, 200)}`);
  }
}
