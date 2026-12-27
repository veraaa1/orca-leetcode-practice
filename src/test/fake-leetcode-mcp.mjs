#!/usr/bin/env node

import readline from 'node:readline'

const validSession = 'fake-valid-session-cookie-value-12345678901234567890'
const signedIn = process.env.LEETCODE_SESSION === validSession
const input = readline.createInterface({ input: process.stdin })

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
}

input.on('line', (line) => {
  const message = JSON.parse(line)
  if (!('id' in message)) return

  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } }
    })
    return
  }

  if (message.method === 'tools/list') {
    const names = signedIn
      ? ['get_user_status', 'run_code', 'submit_solution', 'get_problem_progress']
      : []
    send({ jsonrpc: '2.0', id: message.id, result: { tools: names.map((name) => ({ name })) } })
    return
  }

  if (message.method === 'tools/call') {
    const { name, arguments: args } = message.params
    let payload
    if (name === 'get_user_status') {
      payload = signedIn
        ? { status: { isSignedIn: true, username: 'orca-tester', avatar: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxIiBoZWlnaHQ9IjEiPjwvc3ZnPg==' } }
        : { error: 'Authentication required' }
    } else if (name === 'run_code') {
      payload = {
        titleSlug: args.titleSlug,
        questionId: '1',
        check: {
          state: 'SUCCESS',
          status_code: 10,
          status_msg: 'Accepted',
          run_success: true,
          total_correct: 3,
          total_testcases: 3,
          code_answer: [[0, 1]],
          expected_code_answer: [[0, 1]],
          compare_result: '1',
          runtime: '3 ms',
          memory: '42.1 MB'
        }
      }
    } else if (name === 'submit_solution') {
      payload = {
        titleSlug: args.titleSlug,
        questionId: '1',
        check: {
          state: 'SUCCESS',
          status_code: 10,
          status_msg: 'Accepted',
          run_success: true,
          total_correct: 58,
          total_testcases: 58,
          runtime: '4 ms',
          memory: '42.2 MB'
        }
      }
    } else if (name === 'get_problem_progress') {
      payload = {
        questions: {
          totalNum: 1,
          questions: [
            {
              titleSlug: 'two-sum',
              questionStatus: 'SOLVED',
              numSubmitted: 2,
              lastSubmittedAt: 1_800_000_000
            }
          ]
        }
      }
    } else {
      payload = { error: `unknown fake tool ${name}` }
    }
    send({ jsonrpc: '2.0', id: message.id, result: toolResult(payload) })
  }
})
