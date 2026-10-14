import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import enMessages from "@/i18n/messages/en.json"
import { ScheduledMessageDialog } from "./scheduled-message-dialog"

function renderDialog(initialScheduledAt?: number) {
  const onConfirm = vi.fn(() => true)
  render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <ScheduledMessageDialog
        open
        onOpenChange={vi.fn()}
        initialScheduledAt={initialScheduledAt}
        onConfirm={onConfirm}
      />
    </NextIntlClientProvider>
  )
  return onConfirm
}

const dateTimeInput = () =>
  screen.getByLabelText(enMessages.Folder.chat.scheduledMessages.dialogTitle, {
    selector: "input",
  })
const confirmButton = () =>
  screen.getByRole("button", {
    name: enMessages.Folder.chat.scheduledMessages.confirm,
  })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(2026, 10, 28, 21, 37))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe("ScheduledMessageDialog", () => {
  it.each([
    { hour: 21, day: "2026-11-28", time: "22:00" },
    { hour: 23, day: "2026-11-29", time: "00:00" },
  ])("defaults to the next full hour at $hour:37", ({ hour, day, time }) => {
    vi.setSystemTime(new Date(2026, 10, 28, hour, 37))
    renderDialog()

    expect(dateTimeInput()).toHaveAttribute("type", "datetime-local")
    expect(dateTimeInput()).toHaveValue(`${day}T${time}`)
  })

  it("loads the existing schedule and accepts a replacement after clearing", async () => {
    const user = userEvent.setup()
    const onConfirm = renderDialog(new Date(2026, 10, 30, 9, 45).getTime())
    expect(dateTimeInput()).toHaveValue("2026-11-30T09:45")

    fireEvent.change(dateTimeInput(), { target: { value: "" } })
    await user.click(confirmButton())
    expect(onConfirm).not.toHaveBeenCalled()
    expect(
      screen.getByText(
        enMessages.Folder.chat.scheduledMessages.futureTimeRequired
      )
    ).toBeVisible()

    fireEvent.change(dateTimeInput(), {
      target: { value: "2026-11-30T10:23" },
    })
    await user.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledWith(
      new Date(2026, 10, 30, 10, 23).getTime()
    )
  })

  it("submits an edited local date and time", async () => {
    const user = userEvent.setup()
    const onConfirm = renderDialog(new Date(2026, 10, 28, 22).getTime())
    fireEvent.change(dateTimeInput(), {
      target: { value: "2026-11-29T22:23" },
    })
    await user.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledWith(
      new Date(2026, 10, 29, 22, 23).getTime()
    )
  })

  it("rejects a past time on the selected day", async () => {
    const user = userEvent.setup()
    const onConfirm = renderDialog()
    fireEvent.change(dateTimeInput(), {
      target: { value: "2026-11-28T20:00" },
    })
    await user.click(confirmButton())

    expect(onConfirm).not.toHaveBeenCalled()
    expect(dateTimeInput()).toHaveAttribute("aria-invalid", "true")
  })
})
