'use strict';

/**
 * WorkBuddy / CodeBuddy Dialect (adapted from stablyai/orca codebuddy-dialect.ts)
 * - Normalizes `codebuddy.ai/toolName` metadata & Bash `Stdout:/Stderr:/Exit Code:` wrappers
 * - Marks non-zero Bash exit codes as `failed` even when the transport reports `completed`
 * - Identifies withheld session-switching slash commands
 */

const SHELL_TAIL = /\nExit Code:\s*(-?\d+)\nSignal:\s*[^\n]*$/;
const STDOUT_PREFIX = 'Stdout: ';
const STDERR_SPLIT = '\nStderr: ';
const EMPTY_STREAM = '(empty)';

function cleanStream(text) {
  const s = String(text || '').replace(/\r\n/g, '\n').trimEnd();
  return s === EMPTY_STREAM ? '' : s;
}

function parseShellStreams(text) {
  if (typeof text !== 'string') return null;
  const tail = SHELL_TAIL.exec(text);
  if (!tail) return null;
  const exitCode = Number(tail[1]);
  const head = text.slice(0, tail.index);
  const split = head.lastIndexOf(STDERR_SPLIT);
  if (!head.startsWith(STDOUT_PREFIX) || split === -1) {
    return { stdout: cleanStream(head), stderr: '', exitCode };
  }
  return {
    stdout: cleanStream(head.slice(STDOUT_PREFIX.length, split)),
    stderr: cleanStream(head.slice(split + STDERR_SPLIT.length)),
    exitCode
  };
}

function extractToolName(update) {
  return update?._meta?.['codebuddy.ai/toolName'] || update?.name || update?.title || undefined;
}

function normalizeToolUpdate(update) {
  if (!update || typeof update !== 'object') return update;

  // Drop streaming argument fragments before status/output arrives
  if (update.status === undefined && update.rawOutput === undefined && update.content) {
    const { content: _drop, ...rest } = update;
    return rest;
  }

  const toolName = extractToolName(update);
  const rawText = update.rawOutput?.type === 'text' ? update.rawOutput.text : (typeof update.rawOutput === 'string' ? update.rawOutput : null);
  const metaExit = update._meta?.['codebuddy.ai/rawResponse']?.exitCode;

  if (toolName === 'Bash' && rawText) {
    const parsed = parseShellStreams(rawText);
    const exitCode = Number.isInteger(metaExit) ? metaExit : parsed?.exitCode;
    if (parsed || Number.isInteger(exitCode)) {
      return {
        ...update,
        status: exitCode === 0 ? (update.status || 'completed') : 'failed',
        rawOutput: {
          stdout: parsed ? parsed.stdout : rawText,
          ...(parsed?.stderr ? { stderr: parsed.stderr } : {}),
          ...(Number.isInteger(exitCode) ? { exitCode } : {})
        }
      };
    }
  }
  return update;
}

module.exports = {
  parseShellStreams,
  dialect: {
    resumePreference: 'resume',
    supportsImagePrompt: false,
    withheldCommands: ['clear', 'new', 'fork', 'branch'],
    extractToolName,
    normalizeToolUpdate
  }
};
