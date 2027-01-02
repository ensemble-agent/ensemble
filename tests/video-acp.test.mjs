import { test } from 'node:test';
import assert from 'node:assert/strict';

const { buildAcpPromptBlocks } = await import('../dist/server/acp-manager.js');

test('buildAcpPromptBlocks forwards video attachments as ACP resource blocks for non-sandbox agents', () => {
  const binaries = [
    {
      category: 'image',
      mimeType: 'image/png',
      containerPath: '/workspace/uploads/pic.png',
      base64Data: 'IMGDATA',
    },
    {
      category: 'video',
      mimeType: 'video/mp4',
      containerPath: '/workspace/uploads/clip.mp4',
      base64Data: 'VIDDATA',
    },
    {
      category: 'doc',
      mimeType: 'application/pdf',
      containerPath: '/workspace/uploads/doc.pdf',
      base64Data: 'PDFDATA',
    },
  ];

  // Agent supporting video + image (no embeddedContext)
  const videoOnly = buildAcpPromptBlocks({
    finalPrompt: 'Describe this video',
    binaries,
    isSandbox: false,
    promptCapabilities: { image: true, video: true },
  });
  assert.equal(videoOnly.length, 3);
  assert.equal(videoOnly[0].type, 'text');
  assert.deepEqual(videoOnly[1], { type: 'image', mimeType: 'image/png', data: 'IMGDATA' });
  assert.deepEqual(videoOnly[2], {
    type: 'resource',
    resource: {
      uri: 'file:///workspace/uploads/clip.mp4',
      mimeType: 'video/mp4',
      blob: 'VIDDATA',
    },
  });

  // Agent supporting embeddedContext (also receives video + PDF)
  const embedded = buildAcpPromptBlocks({
    finalPrompt: 'Analyze all attachments',
    binaries,
    isSandbox: false,
    promptCapabilities: { image: true, embeddedContext: true },
  });
  assert.equal(embedded.length, 4);
  assert.equal(embedded[2].type, 'resource');
  assert.equal(embedded[2].resource.mimeType, 'video/mp4');
  assert.equal(embedded[3].type, 'resource');
  assert.equal(embedded[3].resource.mimeType, 'application/pdf');

  // Sandbox harness receives video via _meta.ensemble.attachments, not duplicate resource block
  const sandbox = buildAcpPromptBlocks({
    finalPrompt: 'Analyze in sandbox',
    binaries,
    isSandbox: true,
    promptCapabilities: { image: true, video: true, embeddedContext: true },
  });
  assert.equal(sandbox.length, 2);
  assert.equal(sandbox[1].type, 'image');
});

test('buildAcpPromptBlocks omits video when agent lacks video and embeddedContext capabilities', () => {
  const blocks = buildAcpPromptBlocks({
    finalPrompt: 'No video cap',
    binaries: [
      {
        category: 'video',
        mimeType: 'video/webm',
        containerPath: '/workspace/uploads/clip.webm',
        base64Data: 'VIDDATA',
      },
    ],
    isSandbox: false,
    promptCapabilities: { image: true },
  });
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'text');
});
