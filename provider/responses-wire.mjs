import crypto from "node:crypto";
import { ControlStateError, maximumControlResponseBytes } from "./provider-errors.mjs";

export function createResponsesWire(providerModel) {
  function responsePayload(body, envelope, tokenUsage) {
    const now = Math.floor(Date.now() / 1000);
    const responseId = `resp_fable_${crypto.randomUUID().replaceAll("-", "")}`;
    let item;
    if (envelope.kind === "tool_call") {
      item = {
        id: `fc_${crypto.randomUUID().replaceAll("-", "")}`,
        type: "function_call",
        status: "completed",
        call_id: `call_${crypto.randomUUID().replaceAll("-", "")}`,
        name: envelope.name,
        arguments: JSON.stringify(envelope.arguments),
      };
    } else {
      item = {
        id: `msg_${crypto.randomUUID().replaceAll("-", "")}`,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: envelope.text, annotations: [] }],
      };
    }
    const outputLength = envelope.kind === "final" ? envelope.text.length : JSON.stringify(envelope.arguments).length;
    return {
      id: responseId,
      object: "response",
      created_at: now,
      status: "completed",
      model: providerModel,
      output: [item],
      parallel_tool_calls: false,
      previous_response_id: body?.previous_response_id ?? null,
      reasoning: body?.reasoning ?? null,
      tool_choice: body?.tool_choice ?? "auto",
      tools: body?.tools ?? [],
      usage: tokenUsage?.total_tokens
        ? tokenUsage
        : {
            input_tokens: Math.max(1, Math.ceil(JSON.stringify(body?.input || []).length / 4)),
            output_tokens: Math.max(1, Math.ceil(outputLength / 4)),
            total_tokens: Math.max(2, Math.ceil(JSON.stringify(body?.input || []).length / 4) + Math.ceil(outputLength / 4)),
          },
    };
  }

  function writeJson(res, status, serialized) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(serialized);
  }

  function sendJson(res, status, payload) {
    writeJson(res, status, JSON.stringify(payload));
  }

  function sendControlJson(res, status, payload) {
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized) > maximumControlResponseBytes) {
      throw new ControlStateError(`control response exceeds ${maximumControlResponseBytes} bytes`);
    }
    writeJson(res, status, serialized);
  }

  function sse(res, event, data) {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }

  function sendStream(res, payload) {
    const item = payload.output[0];
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const inProgress = { ...payload, status: "in_progress", output: [] };
    sse(res, "response.created", { type: "response.created", response: inProgress });
    sse(res, "response.in_progress", { type: "response.in_progress", response: inProgress });
    if (item.type === "function_call") {
      sse(res, "response.output_item.added", {
        type: "response.output_item.added",
        output_index: 0,
        item: { ...item, status: "in_progress", arguments: "" },
      });
      sse(res, "response.function_call_arguments.delta", {
        type: "response.function_call_arguments.delta",
        item_id: item.id,
        output_index: 0,
        delta: item.arguments,
      });
      sse(res, "response.function_call_arguments.done", {
        type: "response.function_call_arguments.done",
        item_id: item.id,
        output_index: 0,
        arguments: item.arguments,
      });
    } else {
      sse(res, "response.output_item.added", {
        type: "response.output_item.added",
        output_index: 0,
        item: { ...item, status: "in_progress", content: [] },
      });
      sse(res, "response.content_part.added", {
        type: "response.content_part.added",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      });
      sse(res, "response.output_text.delta", {
        type: "response.output_text.delta",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: item.content[0].text,
      });
      sse(res, "response.output_text.done", {
        type: "response.output_text.done",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        text: item.content[0].text,
      });
      sse(res, "response.content_part.done", {
        type: "response.content_part.done",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        part: item.content[0],
      });
    }
    sse(res, "response.output_item.done", { type: "response.output_item.done", output_index: 0, item });
    sse(res, "response.completed", { type: "response.completed", response: payload });
    res.write("data: [DONE]\n\n");
    res.end();
  }

  function modelList() {
    return {
      object: "list",
      data: [{ id: providerModel, object: "model", created: 0, owned_by: "local-subscription-bridge" }],
    };
  }

  return { modelList, responsePayload, sendControlJson, sendJson, sendStream };
}
