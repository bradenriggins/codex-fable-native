import assert from "node:assert/strict";
import test from "node:test";
import { RequestCapacity } from "../provider/request-capacity.mjs";

test("global active plus queued reservations have a stable typed cap", () => {
  const capacity = new RequestCapacity({ maximumActive: 1, maximumQueued: 1, maximumPerThread: 2 });
  const releaseOne = capacity.reserve("thread-one");
  const releaseTwo = capacity.reserve("thread-two");
  assert.throws(
    () => capacity.reserve("thread-three"),
    (error) => error.code === "provider_queue_capacity_exceeded" && error.status === 503 && error.retryable,
  );
  releaseOne();
  const releaseThree = capacity.reserve("thread-three");
  releaseTwo();
  releaseThree();
  assert.equal(capacity.total, 0);
});

test("same-thread reservations cannot create an unbounded serialized backlog", () => {
  const capacity = new RequestCapacity({ maximumActive: 4, maximumQueued: 8, maximumPerThread: 1 });
  const release = capacity.reserve("one-thread");
  assert.throws(
    () => capacity.reserve("one-thread"),
    (error) => error.code === "provider_thread_queue_capacity_exceeded" && error.status === 503 && error.retryable,
  );
  release();
  release();
  assert.equal(capacity.total, 0);
});
