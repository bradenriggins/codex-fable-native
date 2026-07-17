import crypto from "node:crypto";
import { ControlStateError, maximumControlResponseBytes } from "./provider-errors.mjs";

export function createResponsesWire(providerModel) {
  function responsePayload(body, envelope, tokenUsage, responseId = null) {
    const now = Math.floor(Date.now() / 1000);
    responseId ||= `resp_fable_${crypto.randomUUID().replaceAll("-", "")}`;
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
        phase: envelope.kind === "progress" ? "commentary" : "final_answer",
        content: [{ type: "output_text", text: envelope.text, annotations: [] }],
      };
    }
    const outputLength = envelope.kind === "tool_call"
      ? JSON.stringify(envelope.arguments).length
      : envelope.text.length;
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
      ...(envelope.kind === "tool_call" ? {} : { end_turn: envelope.kind === "final" }),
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

  function startStream(res, body) {
    const responseId = `resp_fable_${crypto.randomUUID().replaceAll("-", "")}`;
    const reasoningId = `rs_${crypto.randomUUID().replaceAll("-", "")}`;
    const progress = "Starting the native Fable session.";
    const inProgress = {
      id: responseId,
      object: "response",
      created_at: Math.floor(Date.now() / 1000),
      status: "in_progress",
      model: providerModel,
      output: [],
      parallel_tool_calls: false,
      previous_response_id: body?.previous_response_id ?? null,
      reasoning: body?.reasoning ?? null,
      tool_choice: body?.tool_choice ?? "auto",
      tools: body?.tools ?? [],
    };
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    sse(res, "response.created", { type: "response.created", response: inProgress });
    sse(res, "response.in_progress", { type: "response.in_progress", response: inProgress });
    sse(res, "response.output_item.added", {
      type: "response.output_item.added",
      output_index: 0,
      item: { id: reasoningId, type: "reasoning", status: "in_progress", summary: [] },
    });
    sse(res, "response.reasoning_summary_part.added", {
      type: "response.reasoning_summary_part.added",
      item_id: reasoningId,
      output_index: 0,
      summary_index: 0,
      part: { type: "summary_text", text: "" },
    });
    sse(res, "response.reasoning_summary_text.delta", {
      type: "response.reasoning_summary_text.delta",
      item_id: reasoningId,
      output_index: 0,
      summary_index: 0,
      delta: progress,
    });
    res.flushHeaders?.();

    let finished = false;
    function finishReasoning() {
      const item = {
        id: reasoningId,
        type: "reasoning",
        status: "completed",
        summary: [{ type: "summary_text", text: progress }],
      };
      if (finished) return item;
      sse(res, "response.reasoning_summary_text.done", {
        type: "response.reasoning_summary_text.done",
        item_id: reasoningId,
        output_index: 0,
        summary_index: 0,
        text: progress,
      });
      sse(res, "response.output_item.done", {
        type: "response.output_item.done",
        output_index: 0,
        item,
      });
      return item;
    }

    return {
      responseId,
      finish(payload) {
        if (finished || res.destroyed) return;
        const reasoningItem = finishReasoning();
        const completed = { ...payload, output: [reasoningItem, ...payload.output] };
        sendStreamOutput(res, completed, 1, payload.output[0]);
        finished = true;
      },
      fail(detail) {
        if (finished || res.destroyed) return;
        const reasoningItem = finishReasoning();
        sse(res, "response.failed", {
          type: "response.failed",
          response: {
            ...inProgress,
            status: "failed",
            output: [reasoningItem],
            error: { code: detail.code, message: detail.message },
          },
        });
        res.write("data: [DONE]\n\n");
        res.end();
        finished = true;
      },
    };
  }

  function sendStreamOutput(res, payload, outputIndex = 0, item = payload.output[0]) {
    if (item.type === "function_call") {
      sse(res, "response.output_item.added", {
        type: "response.output_item.added",
        output_index: outputIndex,
        item: { ...item, status: "in_progress", arguments: "" },
      });
      sse(res, "response.function_call_arguments.delta", {
        type: "response.function_call_arguments.delta",
        item_id: item.id,
        output_index: outputIndex,
        delta: item.arguments,
      });
      sse(res, "response.function_call_arguments.done", {
        type: "response.function_call_arguments.done",
        item_id: item.id,
        output_index: outputIndex,
        arguments: item.arguments,
      });
    } else {
      sse(res, "response.output_item.added", {
        type: "response.output_item.added",
        output_index: outputIndex,
        item: { ...item, status: "in_progress", content: [] },
      });
      sse(res, "response.content_part.added", {
        type: "response.content_part.added",
        item_id: item.id,
        output_index: outputIndex,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      });
      sse(res, "response.output_text.delta", {
        type: "response.output_text.delta",
        item_id: item.id,
        output_index: outputIndex,
        content_index: 0,
        delta: item.content[0].text,
      });
      sse(res, "response.output_text.done", {
        type: "response.output_text.done",
        item_id: item.id,
        output_index: outputIndex,
        content_index: 0,
        text: item.content[0].text,
      });
      sse(res, "response.content_part.done", {
        type: "response.content_part.done",
        item_id: item.id,
        output_index: outputIndex,
        content_index: 0,
        part: item.content[0],
      });
    }
    sse(res, "response.output_item.done", { type: "response.output_item.done", output_index: outputIndex, item });
    sse(res, "response.completed", { type: "response.completed", response: payload });
    res.write("data: [DONE]\n\n");
    res.end();
  }

  function sendStream(res, payload) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const inProgress = { ...payload, status: "in_progress", output: [] };
    sse(res, "response.created", { type: "response.created", response: inProgress });
    sse(res, "response.in_progress", { type: "response.in_progress", response: inProgress });
    sendStreamOutput(res, payload);
  }

  function modelList() {
    return {
      object: "list",
      data: [{ id: providerModel, object: "model", created: 0, owned_by: "local-subscription-bridge" }],
    };
  }

  return { modelList, responsePayload, sendControlJson, sendJson, sendStream, startStream };
}
