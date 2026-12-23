# Adapted from tool_io.py. See LICENSE.
from dataclasses import dataclass, field
from typing import Any

@dataclass(slots=True)
class ToolCall:
    tool_call_id: str
    tool_name: str
    arguments: dict[str, Any]
    path_hint: str = ""


@dataclass(slots=True)
class ToolResult:
    tool_call_id: str
    tool_name: str
    is_error: bool
    result_text: str
    details: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class ToolInvocation:
    call: ToolCall
    result: ToolResult | None = None

    @property
    def tool_call_id(self) -> str:
        return self.call.tool_call_id

    @property
    def tool_name(self) -> str:
        return self.call.tool_name

    @property
    def arguments(self) -> dict[str, Any]:
        return self.call.arguments

    @property
    def path_hint(self) -> str:
        return self.call.path_hint

    @property
    def has_result(self) -> bool:
        return self.result is not None

    @property
    def is_error(self) -> bool:
        return bool(self.result and self.result.is_error)

    @property
    def result_text(self) -> str:
        return self.result.result_text if self.result else ""

    @property
    def details(self) -> dict[str, Any]:
        return self.result.details if self.result else {}

    @property
    def diff(self) -> str | None:
        diff = self.details.get("diff")
        return diff if isinstance(diff, str) else None


def iter_tool_invocations(entries):
    pending = {}
    for entry in entries:
        if entry["type"] == "compaction":
            yield None
        if entry["type"] != "message":
            continue
        message = entry["message"]
        if message["role"] == "user":
            yield None
        if message["role"] == "assistant":
            for item in message["content"]:
                if item["type"] != "toolCall":
                    continue
                args = item.get("arguments") or {}
                pending[item["id"]] = ToolCall(item["id"], item["name"], args, args.get("path", ""))
        elif message["role"] == "toolResult":
            tool_call_id = message["toolCallId"]
            call = pending.pop(tool_call_id, None)
            if call is None:
                continue
            content = message["content"]
            text = content if isinstance(content, str) else "\n".join(
                block["text"] for block in content if block["type"] == "text"
            )
            yield ToolInvocation(call, ToolResult(
                tool_call_id, call.tool_name, message.get("isError") is True,
                text, message.get("details") or {}
            ))
