import * as core from '@actions/core'
import * as exec from '@actions/exec'
import * as fs from 'fs'

// Mock the modules
jest.mock('@actions/core')
jest.mock('@actions/exec')
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  writeFileSync: jest.fn(),
  existsSync: jest.fn(() => true),
  unlinkSync: jest.fn()
}))

// Mock https module
jest.mock('https', () => ({
  request: jest.fn()
}))

const mockedCore = jest.mocked(core)
const mockedExec = jest.mocked(exec)
const mockedFs = jest.mocked(fs)

describe('Gigalixir Deploy Action', () => {
  const originalEnv = process.env

  beforeEach(() => {
    jest.clearAllMocks()

    // Reset environment
    process.env = { ...originalEnv, GITHUB_SHA: 'abc123' }

    // Default mock implementations for deploy action
    mockedCore.getInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        gigalixir_email: 'test@example.com',
        gigalixir_api_key: 'test-api-key',
        app_name: 'test-app',
        action: 'deploy',
        git_ref: '',
        github_deployments: 'false'
      }
      return inputs[name] || ''
    })

    mockedExec.exec.mockResolvedValue(0)
    mockedFs.existsSync.mockReturnValue(true)
  })

  afterEach(() => {
    // Clean up any INPUT_CONFIG_* env vars set during tests
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('INPUT_CONFIG_')) {
        delete process.env[key]
      }
    }
    process.env = originalEnv
  })

  // Import run function fresh for each test
  async function runAction(): Promise<void> {
    const { run } = await import('../src/main')
    await run()
  }

  describe('deploy action', () => {
    it('should mask the API key', async () => {
      await runAction()
      expect(mockedCore.setSecret).toHaveBeenCalledWith('test-api-key')
    })

    it('should configure git credentials', async () => {
      await runAction()

      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'config',
        '--local',
        'credential.helper',
        'store --file=.git-credentials'
      ])
    })

    it('should write credentials file with correct content', async () => {
      await runAction()

      expect(mockedFs.writeFileSync).toHaveBeenCalledWith(
        '.git-credentials',
        'https://test%40example.com:test-api-key@git.gigalixir.com\n',
        { mode: 0o600 }
      )
    })

    it('should add gigalixir remote when it does not exist', async () => {
      mockedExec.exec.mockImplementation(async (_cmd, args) => {
        if (args && args.includes('get-url')) {
          throw new Error('Remote not found')
        }
        return 0
      })

      await runAction()

      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'remote',
        'add',
        'gigalixir',
        'https://git.gigalixir.com/test-app.git/'
      ])
    })

    it('should update gigalixir remote when it exists', async () => {
      mockedExec.exec.mockResolvedValue(0)

      await runAction()

      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'remote',
        'set-url',
        'gigalixir',
        'https://git.gigalixir.com/test-app.git/'
      ])
    })

    it('should push to gigalixir master branch', async () => {
      await runAction()

      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'push',
        'gigalixir',
        'abc123:refs/heads/main',
        '-f'
      ])
    })

    it('should use git_ref input when provided', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          git_ref: 'v1.0.0'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'push',
        'gigalixir',
        'v1.0.0:refs/heads/main',
        '-f'
      ])
    })

    it('should set deploy_status output on success', async () => {
      await runAction()

      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })

    it('should set app_name and app_url outputs', async () => {
      await runAction()

      expect(mockedCore.setOutput).toHaveBeenCalledWith('app_name', 'test-app')
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'app_url',
        'https://test-app.gigalixirapp.com'
      )
    })

    it('should clean up credentials file after deployment', async () => {
      await runAction()

      expect(mockedFs.unlinkSync).toHaveBeenCalledWith('.git-credentials')
    })

    it('should handle errors and set failure status', async () => {
      mockedExec.exec.mockRejectedValue(new Error('Git push failed'))

      await runAction()

      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'failure'
      )
      expect(mockedCore.setFailed).toHaveBeenCalledWith('Git push failed')
    })

    it('should use git subtree push when app_subfolder is set', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          git_ref: '',
          app_subfolder: 'apps/my-app',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'subtree',
        'push',
        '--prefix',
        'apps/my-app',
        'gigalixir',
        'main'
      ])
    })

    it('should not use subtree push when app_subfolder is empty', async () => {
      await runAction()

      expect(mockedExec.exec).not.toHaveBeenCalledWith(
        'git',
        expect.arrayContaining(['subtree'])
      )
      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'push',
        'gigalixir',
        'abc123:refs/heads/main',
        '-f'
      ])
    })

    it('should add clean cache header when clean_build_cache is true', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          git_ref: '',
          clean_build_cache: 'true',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        '-c',
        'http.extraheader=GIGALIXIR-CLEAN: true',
        'push',
        'gigalixir',
        'abc123:refs/heads/main',
        '-f'
      ])
    })

    it('should add clean cache header to subtree push when both options set', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          git_ref: '',
          app_subfolder: 'apps/my-app',
          clean_build_cache: 'true',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        '-c',
        'http.extraheader=GIGALIXIR-CLEAN: true',
        'subtree',
        'push',
        '--prefix',
        'apps/my-app',
        'gigalixir',
        'main'
      ])
    })

    it('should not add clean cache header when clean_build_cache is false', async () => {
      await runAction()

      expect(mockedExec.exec).not.toHaveBeenCalledWith(
        'git',
        expect.arrayContaining(['GIGALIXIR-CLEAN'])
      )
    })
  })

  describe('config_ prefix', () => {
    // Helper to set up https mock for API responses
    function mockHttpsResponse(statusCode: number, body: string): void {
      const https = require('https')
      https.request.mockImplementation(
        (
          _options: unknown,
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          const res = {
            statusCode,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb(body)
              if (event === 'end') cb()
            })
          }
          callback(res)
          return {
            on: jest.fn(),
            write: jest.fn(),
            end: jest.fn()
          }
        }
      )
    }

    it('should set config before deploy when config_ inputs are provided', async () => {
      process.env.INPUT_CONFIG_FOO = 'bar'
      process.env.INPUT_CONFIG_BAZ = 'qux'
      mockHttpsResponse(201, '{}')

      await runAction()

      const https = require('https')
      expect(https.request).toHaveBeenCalledWith(
        expect.objectContaining({
          hostname: 'api.gigalixir.com',
          path: '/api/apps/test-app/configs',
          method: 'POST'
        }),
        expect.any(Function)
      )
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(
        JSON.stringify({
          configs: { FOO: 'bar', BAZ: 'qux' },
          avoid_restart: true
        })
      )
    })

    it('should handle values containing special characters', async () => {
      process.env.INPUT_CONFIG_DATABASE_URL = 'postgres://u:p@host/db?opt=1'
      mockHttpsResponse(201, '{}')

      await runAction()

      const https = require('https')
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(
        JSON.stringify({
          configs: { DATABASE_URL: 'postgres://u:p@host/db?opt=1' },
          avoid_restart: true
        })
      )
    })

    it('should fail when config API returns error', async () => {
      process.env.INPUT_CONFIG_FOO = 'bar'
      mockHttpsResponse(422, '{"errors":{"configs":["is invalid"]}}')

      await runAction()

      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('API request failed: 422')
      )
    })

    it('should not make API call when no config_ inputs exist', async () => {
      await runAction()

      const https = require('https')
      expect(https.request).not.toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/api/apps/test-app/configs'
        }),
        expect.any(Function)
      )
    })
  })

  describe('configs input', () => {
    function mockHttpsResponse(statusCode: number, body: string): void {
      const https = require('https')
      https.request.mockImplementation(
        (
          _options: unknown,
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          const res = {
            statusCode,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb(body)
              if (event === 'end') cb()
            })
          }
          callback(res)
          return {
            on: jest.fn(),
            write: jest.fn(),
            end: jest.fn()
          }
        }
      )
    }

    it('should set config from multiline KEY=VALUE input', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          configs: 'FOO=bar\nBAZ=qux',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockHttpsResponse(201, '{}')

      await runAction()

      const https = require('https')
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(
        JSON.stringify({
          configs: { FOO: 'bar', BAZ: 'qux' },
          avoid_restart: true
        })
      )
    })

    it('should handle values containing equals signs', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          configs: 'DATABASE_URL=postgres://u:p@host/db?opt=1',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockHttpsResponse(201, '{}')

      await runAction()

      const https = require('https')
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(
        JSON.stringify({
          configs: { DATABASE_URL: 'postgres://u:p@host/db?opt=1' },
          avoid_restart: true
        })
      )
    })

    it('should skip blank lines and comments', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          configs: '# a comment\nFOO=bar\n\nBAZ=qux\n',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockHttpsResponse(201, '{}')

      await runAction()

      const https = require('https')
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(
        JSON.stringify({
          configs: { FOO: 'bar', BAZ: 'qux' },
          avoid_restart: true
        })
      )
    })

    it('should warn on invalid lines without equals sign', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          configs: 'INVALID_LINE\nFOO=bar',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockHttpsResponse(201, '{}')

      await runAction()

      expect(mockedCore.warning).toHaveBeenCalledWith(
        expect.stringContaining("no '=' found")
      )
      const https = require('https')
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(
        JSON.stringify({
          configs: { FOO: 'bar' },
          avoid_restart: true
        })
      )
    })

    it('should merge configs input with legacy config_ prefix', async () => {
      process.env.INPUT_CONFIG_LEGACY = 'old_way'
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          configs: 'NEW_WAY=yes',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockHttpsResponse(201, '{}')

      await runAction()

      const https = require('https')
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(
        JSON.stringify({
          configs: { LEGACY: 'old_way', NEW_WAY: 'yes' },
          avoid_restart: true
        })
      )
    })
  })

  describe('deployment verification', () => {
    // Helper to set up https mock for sequential API responses
    function mockHttpsResponses(
      responses: { statusCode: number; body: string }[]
    ): void {
      const https = require('https')
      let callIndex = 0
      https.request.mockImplementation(
        (
          _options: unknown,
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          const response =
            responses[callIndex] || responses[responses.length - 1]
          callIndex++
          const res = {
            statusCode: response.statusCode,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb(response.body)
              if (event === 'end') cb()
            })
          }
          callback(res)
          return {
            on: jest.fn(),
            write: jest.fn(),
            end: jest.fn()
          }
        }
      )
    }

    // Mock exec to handle git rev-parse for SHA resolution
    function mockExecWithRevParse(sha: string): void {
      mockedExec.exec.mockImplementation(
        async (_cmd: string, args?: string[], options?: exec.ExecOptions) => {
          if (args && args[0] === 'rev-parse' && options?.listeners) {
            const listeners = options.listeners as {
              stdout?: (data: Buffer) => void
            }
            listeners.stdout?.(Buffer.from(sha))
          }
          return 0
        }
      )
    }

    beforeEach(() => {
      jest.useFakeTimers({ advanceTimers: true })
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it('should skip verification when deploy_timeout is 0', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          git_ref: '',
          deploy_timeout: '0',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      await runAction()

      const https = require('https')
      expect(https.request).not.toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/api/apps/test-app/status'
        }),
        expect.any(Function)
      )
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })

    it('should skip verification when deploy_timeout is not set', async () => {
      await runAction()

      const https = require('https')
      expect(https.request).not.toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/api/apps/test-app/status'
        }),
        expect.any(Function)
      )
    })

    it('should poll until all new pods are healthy', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          git_ref: '',
          deploy_timeout: '90',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockExecWithRevParse('abc123')

      // First poll: old pods still running, new pod starting
      // Second poll: all new pods healthy
      mockHttpsResponses([
        {
          statusCode: 200,
          body: JSON.stringify({
            data: {
              replicas_desired: 1,
              pods: [
                {
                  name: 'test-app-old',
                  sha: 'oldsha1',
                  status: 'Healthy',
                  version: '1'
                },
                {
                  name: 'test-app-new',
                  sha: 'abc123',
                  status: 'Starting',
                  version: '2'
                }
              ]
            }
          })
        },
        {
          statusCode: 200,
          body: JSON.stringify({
            data: {
              replicas_desired: 1,
              pods: [
                {
                  name: 'test-app-new',
                  sha: 'abc123',
                  status: 'Healthy',
                  version: '2'
                }
              ]
            }
          })
        }
      ])

      const actionPromise = runAction()
      // Advance past the first poll interval
      await jest.advanceTimersByTimeAsync(10_000)
      await actionPromise

      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
      expect(mockedCore.info).toHaveBeenCalledWith(
        expect.stringContaining('Deployment rollout complete')
      )
    })

    it('should timeout and call setFailed with status summary', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          git_ref: '',
          deploy_timeout: '15',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockExecWithRevParse('abc123')

      // All polls return unhealthy pods
      mockHttpsResponses([
        {
          statusCode: 200,
          body: JSON.stringify({
            data: {
              replicas_desired: 1,
              pods: [
                {
                  name: 'test-app-pod',
                  sha: 'abc123',
                  status: 'Starting',
                  version: '2'
                }
              ]
            }
          })
        }
      ])

      const actionPromise = runAction()
      // Advance timers past the timeout
      await jest.advanceTimersByTimeAsync(30_000)
      await actionPromise

      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('Deployment rollout timed out after 15s')
      )
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'failure'
      )
    })

    it('should handle API errors during polling gracefully', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          git_ref: '',
          deploy_timeout: '90',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockExecWithRevParse('abc123')

      // First poll: API error, second poll: success
      mockHttpsResponses([
        {
          statusCode: 500,
          body: 'Internal Server Error'
        },
        {
          statusCode: 200,
          body: JSON.stringify({
            data: {
              replicas_desired: 1,
              pods: [
                {
                  name: 'test-app-pod',
                  sha: 'abc123',
                  status: 'Healthy',
                  version: '2'
                }
              ]
            }
          })
        }
      ])

      const actionPromise = runAction()
      await jest.advanceTimersByTimeAsync(10_000)
      await actionPromise

      expect(mockedCore.warning).toHaveBeenCalledWith(
        expect.stringContaining('Failed to check deployment status')
      )
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })
  })

  describe('destroy action', () => {
    function mockHttpsResponses(
      responses: { statusCode: number; body: string }[]
    ): void {
      const https = require('https')
      let callIndex = 0
      https.request.mockImplementation(
        (
          _options: unknown,
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          const response =
            responses[callIndex] || responses[responses.length - 1]
          callIndex++
          const res = {
            statusCode: response.statusCode,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb(response.body)
              if (event === 'end') cb()
            })
          }
          callback(res)
          return {
            on: jest.fn(),
            write: jest.fn(),
            end: jest.fn()
          }
        }
      )
    }

    it('should scale to 0 replicas before deleting the app', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'destroy',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      // 1st call: GET app (check exists) -> 200
      // 2nd call: PUT scale -> 200
      // 3rd call: DELETE app -> 200
      mockHttpsResponses([
        { statusCode: 200, body: '{}' },
        { statusCode: 200, body: '{}' },
        { statusCode: 200, body: '{}' }
      ])

      await runAction()

      const https = require('https')
      const calls = https.request.mock.calls

      // Verify scale call happens before delete
      const scaleCall = calls.find(
        (c: [{ path: string; method: string }]) =>
          c[0].path === '/api/apps/test-app/scale' && c[0].method === 'PUT'
      )
      const deleteCall = calls.find(
        (c: [{ path: string; method: string }]) =>
          c[0].path === '/api/apps/test-app' && c[0].method === 'DELETE'
      )
      expect(scaleCall).toBeDefined()
      expect(deleteCall).toBeDefined()

      // Verify scale sends replicas: 0
      const scaleCallIndex = calls.indexOf(scaleCall)
      const deleteCallIndex = calls.indexOf(deleteCall)
      expect(scaleCallIndex).toBeLessThan(deleteCallIndex)

      const writeCall = https.request.mock.results[scaleCallIndex].value.write
      expect(writeCall).toHaveBeenCalledWith(JSON.stringify({ replicas: 0 }))

      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })
  })

  describe('action types', () => {
    it('should handle unknown action type', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'unknown_action'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        'Unknown action: unknown_action'
      )
    })
  })

  describe('backwards-compatible aliases', () => {
    it('should accept deprecated input names with warnings', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          GIGALIXIR_USERNAME: 'old@example.com',
          GIGALIXIR_PASSWORD: 'old-api-key',
          GIGALIXIR_APP: 'old-app',
          action: 'deploy',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedCore.warning).toHaveBeenCalledWith(
        "Input 'GIGALIXIR_USERNAME' is deprecated. Use 'gigalixir_email' instead."
      )
      expect(mockedCore.warning).toHaveBeenCalledWith(
        "Input 'GIGALIXIR_PASSWORD' is deprecated. Use 'gigalixir_api_key' instead."
      )
      expect(mockedCore.warning).toHaveBeenCalledWith(
        "Input 'GIGALIXIR_APP' is deprecated. Use 'app_name' instead."
      )
      expect(mockedCore.setSecret).toHaveBeenCalledWith('old-api-key')
    })

    it('should prefer new input names over deprecated ones', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'new@example.com',
          gigalixir_api_key: 'new-api-key',
          app_name: 'new-app',
          GIGALIXIR_USERNAME: 'old@example.com',
          GIGALIXIR_PASSWORD: 'old-api-key',
          GIGALIXIR_APP: 'old-app',
          action: 'deploy',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      await runAction()

      // Should not warn when new names are provided
      expect(mockedCore.warning).not.toHaveBeenCalledWith(
        expect.stringContaining('deprecated')
      )
      expect(mockedCore.setSecret).toHaveBeenCalledWith('new-api-key')
    })

    it('should fail when neither new nor deprecated email is provided', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        "Input required and not supplied: 'gigalixir_email'"
      )
    })

    it('should fail when MIGRATIONS is set to true', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          MIGRATIONS: 'true'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining(
          'MIGRATIONS and SSH_PRIVATE_KEY inputs are not supported'
        )
      )
      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('gigalixir/gigalixir-action@v0')
      )
    })

    it('should fail when SSH_PRIVATE_KEY is provided', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'deploy',
          SSH_PRIVATE_KEY: 'some-key'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining(
          'MIGRATIONS and SSH_PRIVATE_KEY inputs are not supported'
        )
      )
    })
  })

  describe('scale action', () => {
    function mockHttpsResponse(statusCode: number, body: string): void {
      const https = require('https')
      https.request.mockImplementation(
        (
          _options: unknown,
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          const res = {
            statusCode,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb(body)
              if (event === 'end') cb()
            })
          }
          callback(res)
          return {
            on: jest.fn(),
            write: jest.fn(),
            end: jest.fn()
          }
        }
      )
    }

    it('should scale with replicas only', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'scale',
          replicas: '2',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockHttpsResponse(200, '{}')

      await runAction()

      const https = require('https')
      expect(https.request).toHaveBeenCalledWith(
        expect.objectContaining({
          hostname: 'api.gigalixir.com',
          path: '/api/apps/test-app/scale',
          method: 'PUT'
        }),
        expect.any(Function)
      )
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(JSON.stringify({ replicas: 2 }))
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })

    it('should scale with size only', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'scale',
          size: '0.5',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockHttpsResponse(200, '{}')

      await runAction()

      const https = require('https')
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(JSON.stringify({ size: 0.5 }))
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })

    it('should scale with both replicas and size', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'scale',
          replicas: '3',
          size: '1.0',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
      mockHttpsResponse(200, '{}')

      await runAction()

      const https = require('https')
      const writeCall = https.request.mock.results[0].value.write
      expect(writeCall).toHaveBeenCalledWith(
        JSON.stringify({ replicas: 3, size: 1 })
      )
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })

    it('should fail when neither replicas nor size is set', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'scale',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      await runAction()

      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        'At least one of replicas or size must be provided for scale action'
      )
    })
  })

  describe('create action with size/replicas', () => {
    function mockHttpsResponses(
      responses: { statusCode: number; body: string }[]
    ): void {
      const https = require('https')
      let callIndex = 0
      https.request.mockImplementation(
        (
          _options: unknown,
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          const response =
            responses[callIndex] || responses[responses.length - 1]
          callIndex++
          const res = {
            statusCode: response.statusCode,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb(response.body)
              if (event === 'end') cb()
            })
          }
          callback(res)
          return {
            on: jest.fn(),
            write: jest.fn(),
            end: jest.fn()
          }
        }
      )
    }

    it('should scale after creating app when size is provided', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'create',
          size: '1.0',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      // 1st call: GET app (check exists) -> 404 (doesn't exist)
      // 2nd call: POST create app -> 201
      // 3rd call: PUT scale -> 200
      mockHttpsResponses([
        { statusCode: 404, body: '{"errors":{"detail":"not found"}}' },
        { statusCode: 201, body: '{}' },
        { statusCode: 200, body: '{}' }
      ])

      await runAction()

      const https = require('https')
      const calls = https.request.mock.calls

      // Verify scale call was made
      const scaleCall = calls.find(
        (c: [{ path: string; method: string }]) =>
          c[0].path === '/api/apps/test-app/scale' && c[0].method === 'PUT'
      )
      expect(scaleCall).toBeDefined()

      // Verify scale sends the size
      const scaleCallIndex = calls.indexOf(scaleCall)
      const writeCall = https.request.mock.results[scaleCallIndex].value.write
      expect(writeCall).toHaveBeenCalledWith(JSON.stringify({ size: 1 }))

      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })

    it('should not scale after creating app when size is not provided', async () => {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'create',
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })

      // 1st call: GET app (check exists) -> 404 (doesn't exist)
      // 2nd call: POST create app -> 201
      mockHttpsResponses([
        { statusCode: 404, body: '{"errors":{"detail":"not found"}}' },
        { statusCode: 201, body: '{}' }
      ])

      await runAction()

      const https = require('https')
      const calls = https.request.mock.calls

      // Verify no scale call was made
      const scaleCall = calls.find(
        (c: [{ path: string; method: string }]) =>
          c[0].path === '/api/apps/test-app/scale' && c[0].method === 'PUT'
      )
      expect(scaleCall).toBeUndefined()

      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })
  })

  describe('create action database_url output', () => {
    function mockHttpsResponses(
      responses: { statusCode: number; body: string }[]
    ): void {
      const https = require('https')
      let callIndex = 0
      https.request.mockImplementation(
        (
          _options: unknown,
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          const response =
            responses[callIndex] || responses[responses.length - 1]
          callIndex++
          const res = {
            statusCode: response.statusCode,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb(response.body)
              if (event === 'end') cb()
            })
          }
          callback(res)
          return {
            on: jest.fn(),
            write: jest.fn(),
            end: jest.fn()
          }
        }
      )
    }

    function mockCreateInputs(databaseSize: string): void {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          gigalixir_email: 'test@example.com',
          gigalixir_api_key: 'test-api-key',
          app_name: 'test-app',
          action: 'create',
          database_size: databaseSize,
          github_deployments: 'false'
        }
        return inputs[name] || ''
      })
    }

    it('should warn that database_url is deprecated when it is set', async () => {
      mockCreateInputs('free')
      mockHttpsResponses([
        { statusCode: 404, body: '{"errors":{"detail":"not found"}}' },
        { statusCode: 201, body: '{}' },
        { statusCode: 201, body: '{"data":{"url":"postgres://masked"}}' }
      ])

      await runAction()

      expect(mockedCore.warning).toHaveBeenCalledWith(
        expect.stringContaining('database_url output is deprecated')
      )
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'database_url',
        'postgres://masked'
      )
    })

    it('should not warn when no database url is returned', async () => {
      mockCreateInputs('free')
      mockHttpsResponses([
        { statusCode: 404, body: '{"errors":{"detail":"not found"}}' },
        { statusCode: 201, body: '{}' },
        { statusCode: 201, body: '{"data":{}}' }
      ])

      await runAction()

      expect(mockedCore.warning).not.toHaveBeenCalledWith(
        expect.stringContaining('database_url')
      )
    })
  })

  describe('user agent', () => {
    it('should send GigalixirGitHubAction/<package version> to the api', async () => {
      const https = require('https')
      https.request.mockImplementation(
        (
          _options: unknown,
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          callback({
            statusCode: 201,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb('{}')
              if (event === 'end') cb()
            })
          })
          return { on: jest.fn(), write: jest.fn(), end: jest.fn() }
        }
      )
      process.env.INPUT_CONFIG_FOO = 'bar'

      await runAction()

      const { version } = require('../package.json')
      expect(version).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
      expect(https.request).toHaveBeenCalledWith(
        expect.objectContaining({
          hostname: 'api.gigalixir.com',
          headers: expect.objectContaining({
            'User-Agent': `GigalixirGitHubAction/${version}`
          })
        }),
        expect.any(Function)
      )
    })
  })

  describe('auth: oidc', () => {
    interface Call {
      path: string
      headers: Record<string, string>
    }
    let calls: Call[]
    let exchangeCount: number

    function mockApi(expiresInMs: number[], statusBody?: unknown): void {
      const https = require('https')
      exchangeCount = 0
      https.request.mockImplementation(
        (
          options: { path: string; headers: Record<string, string> },
          callback: (res: {
            statusCode: number
            on: (event: string, cb: (data?: string) => void) => void
          }) => void
        ) => {
          calls.push({ path: options.path, headers: options.headers })
          let body = '{}'
          if (options.path.endsWith('/builder_tokens')) {
            const n = exchangeCount++
            body = JSON.stringify({
              username: `pub${n}`,
              password: `secret${n}`,
              expires_at: new Date(
                Date.now() + expiresInMs[Math.min(n, expiresInMs.length - 1)]
              ).toISOString()
            })
          } else if (options.path.endsWith('/status')) {
            body = JSON.stringify(statusBody)
          }
          callback({
            statusCode: 200,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb(body)
              if (event === 'end') cb()
            })
          })
          return { on: jest.fn(), write: jest.fn(), end: jest.fn() }
        }
      )
    }

    function setInputs(extra: Record<string, string> = {}): void {
      mockedCore.getInput.mockImplementation((name: string) => {
        const inputs: Record<string, string> = {
          auth: 'oidc',
          app_name: 'test-app',
          action: 'deploy',
          ...extra
        }
        return inputs[name] || ''
      })
    }

    beforeEach(() => {
      calls = []
      let n = 0
      mockedCore.getIDToken.mockImplementation(async () => `idtoken${n++}`)
      mockApi([600_000])
    })

    it('should not require the email or api key', async () => {
      setInputs()
      await runAction()
      expect(mockedCore.setFailed).not.toHaveBeenCalled()
      expect(mockedCore.setOutput).toHaveBeenCalledWith(
        'deploy_status',
        'success'
      )
    })

    it('should exchange a fresh ID token for the gigalixir audience', async () => {
      setInputs()
      await runAction()
      expect(mockedCore.getIDToken).toHaveBeenCalledWith(
        'https://api.gigalixir.com'
      )
      expect(calls[0].path).toBe('/api/apps/test-app/builder_tokens')
      expect(calls[0].headers.Authorization).toBe('Bearer idtoken0')
    })

    it('should write the returned pair to the credential store and push', async () => {
      setInputs()
      await runAction()
      expect(mockedFs.writeFileSync).toHaveBeenCalledWith(
        '.git-credentials',
        'https://pub0:secret0@git.gigalixir.com\n',
        { mode: 0o600 }
      )
      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'push',
        'gigalixir',
        'abc123:refs/heads/main',
        '-f'
      ])
    })

    it('should push with git subtree when app_subfolder is set', async () => {
      setInputs({ app_subfolder: 'apps/web' })
      await runAction()
      expect(mockedExec.exec).toHaveBeenCalledWith('git', [
        'subtree',
        'push',
        '--prefix',
        'apps/web',
        'gigalixir',
        'main'
      ])
    })

    it('should mask the ID token and the builder password', async () => {
      setInputs()
      await runAction()
      expect(mockedCore.setSecret).toHaveBeenCalledWith('idtoken0')
      expect(mockedCore.setSecret).toHaveBeenCalledWith('secret0')
    })

    it('should name id-token: write when the ID token is unavailable', async () => {
      setInputs()
      mockedCore.getIDToken.mockRejectedValue(new Error('no request url'))
      await runAction()
      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('id-token: write')
      )
      expect(mockedExec.exec).not.toHaveBeenCalledWith(
        'git',
        expect.arrayContaining(['push'])
      )
    })

    it('should fail on an exchange the server refuses', async () => {
      setInputs()
      const https = require('https')
      https.request.mockImplementation(
        (_o: unknown, callback: (res: unknown) => void) => {
          callback({
            statusCode: 401,
            on: jest.fn((event: string, cb: (data?: string) => void) => {
              if (event === 'data') cb('{}')
              if (event === 'end') cb()
            })
          })
          return { on: jest.fn(), write: jest.fn(), end: jest.fn() }
        }
      )
      await runAction()
      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('refused')
      )
    })

    it('should reject actions other than deploy', async () => {
      setInputs({ action: 'destroy' })
      await runAction()
      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('only supports action: deploy')
      )
      expect(mockedCore.getIDToken).not.toHaveBeenCalled()
    })

    it('should reject configs', async () => {
      setInputs({ configs: 'A=b' })
      await runAction()
      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('cannot set config')
      )
    })

    it('should reject an unknown auth value', async () => {
      setInputs({ auth: 'magic' })
      await runAction()
      expect(mockedCore.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('Invalid auth')
      )
    })

    describe('status polling', () => {
      const healthy = {
        data: {
          replicas_desired: 1,
          pods: [
            {
              name: 'test-app-1',
              sha: 'abc123',
              status: 'Healthy',
              version: '1'
            }
          ]
        }
      }

      beforeEach(() => {
        setInputs({ deploy_timeout: '60' })
        mockedExec.exec.mockImplementation(
          async (_c: string, args?: string[], options?: exec.ExecOptions) => {
            if (args && args[0] === 'rev-parse' && options?.listeners) {
              ;(options.listeners as { stdout?: (d: Buffer) => void }).stdout?.(
                Buffer.from('abc123')
              )
            }
            return 0
          }
        )
      })

      it('should poll with the builder token and not re-exchange while it is fresh', async () => {
        mockApi([600_000], healthy)
        await runAction()
        const status = calls.find((c) => c.path.endsWith('/status'))
        const expected = Buffer.from('pub0:secret0').toString('base64')
        expect(status?.headers.Authorization).toBe(`Basic ${expected}`)
        expect(mockedCore.getIDToken).toHaveBeenCalledTimes(1)
      })

      it('should re-exchange with a fresh ID token when under 2 minutes remain', async () => {
        mockApi([60_000, 600_000], healthy)
        await runAction()
        expect(mockedCore.getIDToken).toHaveBeenCalledTimes(2)
        const bearers = calls
          .filter((c) => c.path.endsWith('/builder_tokens'))
          .map((c) => c.headers.Authorization)
        expect(bearers).toEqual(['Bearer idtoken0', 'Bearer idtoken1'])
        const status = calls.find((c) => c.path.endsWith('/status'))
        const expected = Buffer.from('pub1:secret1').toString('base64')
        expect(status?.headers.Authorization).toBe(`Basic ${expected}`)
      })
    })
  })

  describe('auth: api_key', () => {
    it('should default to api_key and never request an ID token', async () => {
      await runAction()
      expect(mockedCore.getIDToken).not.toHaveBeenCalled()
      expect(mockedFs.writeFileSync).toHaveBeenCalledWith(
        '.git-credentials',
        'https://test%40example.com:test-api-key@git.gigalixir.com\n',
        { mode: 0o600 }
      )
    })
  })
})
