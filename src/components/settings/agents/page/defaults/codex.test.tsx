import { fireEvent, screen, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { codexBundledCatalog } from "@/lib/api"
import type { AcpAgentInfo, CodexSandboxSettings } from "@/lib/types"

import { agentInfo, agentPage, showSection } from "../test-fixtures"
import { discardTexts } from "../text-drafts"
import { CodexDefaults } from "./codex"

// What isn't answered below never settles: nothing reaches a backend.
vi.mock("@/lib/api", async (orig) =>
  Object.fromEntries(
    Object.entries(await orig<Record<string, unknown>>()).map(
      ([name, value]) => [
        name,
        typeof value === "function"
          ? vi.fn(() => new Promise(() => {}))
          : value,
      ]
    )
  )
)

const API_KEY = JSON.stringify({ OPENAI_API_KEY: "••••test" })
const CHATGPT = JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null })

const CONFIG = [
  "# mine",
  'model = "gpt-5.5"',
  'model_provider = "codeg"',
  "",
  "[model_providers.codeg]",
  'base_url = "https://relay.example/v1"',
  'name = "codeg"',
  'wire_api = "responses"',
  "requires_openai_auth = true",
  "",
].join("\n")

const NOTHING_SET: CodexSandboxSettings = {
  approval_policy: null,
  granular: null,
  sandbox_mode: null,
  workspace_write: {
    writable_roots: [],
    network_access: false,
    exclude_tmpdir_env_var: false,
    exclude_slash_tmp: false,
  },
  shadowed_by_default_permissions: false,
  has_permissions_table: false,
}

function open(more: Partial<AcpAgentInfo> = {}) {
  const page = agentPage(
    agentInfo({
      agent_type: "codex",
      name: "Codex CLI",
      codex_auth_json: API_KEY,
      codex_config_toml: CONFIG,
      codex_sandbox_settings: NOTHING_SET,
      ...more,
    })
  )
  showSection(page, <CodexDefaults />)
  return page
}

const sandbox = (more: Partial<CodexSandboxSettings>) => ({
  codex_sandbox_settings: { ...NOTHING_SET, ...more },
})

beforeEach(() => {
  vi.clearAllMocks()
  discardTexts()
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.mocked(codexBundledCatalog).mockResolvedValue([
    { slug: "gpt-5.5", display_name: "GPT-5.5", visibility: "list" },
    { slug: "gpt-5.5-mini", display_name: "GPT-5.5 mini", visibility: "list" },
  ])
})

describe("Codex defaults", () => {
  it("shows the saved sandbox, context, and provider without enabling changes", () => {
    const page = open({
      ...sandbox({ sandbox_mode: "workspace-write" }),
      codex_config_toml: "model_context_window = 2000000\n" + CONFIG,
    })
    for (const control of [
      ...screen.getAllByRole("combobox"),
      ...screen.getAllByRole("switch", {
        name: /^(?!Suggest the next message$)/,
      }),
      screen.getByRole("textbox", { name: "Auto-compact threshold" }),
    ]) {
      expect(control).toBeDisabled()
    }
    expect(screen.getByRole("switch", { name: "1M context" })).toBeChecked()
    expect(
      screen.getByRole("textbox", { name: "Extra writable folders" })
    ).toHaveAttribute("readonly")
    expect(page.writeConfig).not.toHaveBeenCalled()
  })

  it("keeps the unsupported policy visible", () => {
    open(sandbox({ approval_policy: "untrusted" }))
    expect(
      screen.getByText(/^codex no longer accepts untrusted/)
    ).toBeInTheDocument()
    expect(
      screen.getByRole("combobox", { name: "Approval policy" })
    ).toBeDisabled()
  })

  it("leaves out what the sandbox mode has no use for", () => {
    open(sandbox({ sandbox_mode: "read-only" }))
    expect(screen.queryByText("Extra writable folders")).toBeNull()
    expect(
      screen.queryByRole("switch", { name: "Allow network access" })
    ).toBeNull()
  })

  it("says so when a permissions profile overrules the mode", () => {
    open(sandbox({ shadowed_by_default_permissions: true }))
    expect(
      screen.getByText(/^config.toml sets default_permissions/)
    ).toBeInTheDocument()
    expect(
      screen.getByRole("combobox", { name: "Sandbox mode" })
    ).toBeDisabled()
  })
  it("aren't shown for a ChatGPT sign-in, which runs on Codex's own list", () => {
    open({ codex_auth_json: CHATGPT })
    expect(screen.queryByText("Models on the terminal's connection")).toBeNull()
  })

  it("lists models without allowing a new default or removal", async () => {
    const page = open()
    const mini = within(
      (await screen.findByText("GPT-5.5 mini")).closest<HTMLElement>(
        "[data-model-row]"
      )!
    )
    for (const name of ["Set as default", "Remove"]) {
      const button = mini.queryByRole("button", { name })
      if (button) expect(button).toBeDisabled()
    }
    expect(page.writeConfig).not.toHaveBeenCalled()
  })
})

describe("the suggested next message", () => {
  const suggestions = () =>
    screen.getByRole("switch", { name: "Suggest the next message" })
  const variable = "CODEX_ACP_PROMPT_SUGGESTIONS"

  it("is on until it is turned off, whatever Codex signs in with", () => {
    const page = open({
      codex_auth_json: CHATGPT,
      codex_config_toml: 'model = "gpt-5.5"\n',
    })
    expect(suggestions()).toBeChecked()
    fireEvent.click(suggestions())
    expect(page.writeEnv).toHaveBeenCalledWith("codex", {
      [variable]: "false",
    })
    expect(page.writeConfig).not.toHaveBeenCalled()
  })

  // It was a variable of the adapter Codex ran through before.
  it("shows a variable set by hand, and takes it out", () => {
    const page = open({ env: { [variable]: "False" } })
    expect(suggestions()).not.toBeChecked()
    fireEvent.click(suggestions())
    expect(page.writeEnv).toHaveBeenCalledWith("codex", { [variable]: null })
  })
})
