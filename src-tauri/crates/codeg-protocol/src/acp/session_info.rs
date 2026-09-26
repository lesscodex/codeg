//! What the `get_session_info` tool's companion side needs of the session
//! lookup; the lookup itself is the app's `acp::session_info`.

/// Hard cap on how many recent turns a single `get_session_info` call may
/// request. The companion clamps the agent-supplied `max_messages` to this, and
/// the resolver treats it as the authoritative ceiling so a pathological value
/// can't blow up the UDS frame or the LLM context.
pub const MAX_SESSION_MESSAGES: u32 = 200;

use serde::{Deserialize, Serialize};

/// How a `send_session_message` request should enter the target's existing
/// conversation flow.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionMessageAction {
    #[default]
    Send,
    Queue,
    Steer,
}
