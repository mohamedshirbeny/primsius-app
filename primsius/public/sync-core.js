(function attachSyncCore(root, factory) {
  const core = factory();
  if (typeof module === "object" && module.exports) module.exports = core;
  if (root) root.PrimsiusSyncCore = core;
})(typeof globalThis === "undefined" ? null : globalThis, function makeSyncCore() {
  "use strict";

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function same(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
  }

  function timestamp(value) {
    const time = Number(value);
    return Number.isSafeInteger(time) && time >= 0 && time <= 8_640_000_000_000_000 ? time : 0;
  }

  function latest(left, right, leftTime, rightTime) {
    return timestamp(rightTime) > timestamp(leftTime) ? right : left;
  }

  function recordMap(records) {
    return new Map((Array.isArray(records) ? records : [])
      .filter((record) => record && typeof record.id === "string" && record.id)
      .map((record) => [record.id, record]));
  }

  function mergeCollection(localRecords, remoteRecords, baseRecords, mergeRecord, sortBy) {
    const local = recordMap(localRecords);
    const remote = recordMap(remoteRecords);
    const base = recordMap(baseRecords);
    const ids = new Set([...local.keys(), ...remote.keys(), ...base.keys()]);
    const merged = [];
    for (const id of ids) {
      const left = local.get(id);
      const right = remote.get(id);
      const previous = base.get(id);
      let value;
      if (previous === undefined) {
        if (left === undefined) value = right;
        else if (right === undefined) value = left;
        else value = mergeRecord(left, right, undefined);
      } else {
        const localChanged = !same(left, previous);
        const remoteChanged = !same(right, previous);
        if (!localChanged) value = right;
        else if (!remoteChanged) value = left;
        else if (left === undefined && right === undefined) value = undefined;
        else if (left === undefined) value = right;
        else if (right === undefined) value = left;
        else value = mergeRecord(left, right, previous);
      }
      if (value !== undefined) merged.push(clone(value));
    }
    if (sortBy) merged.sort(sortBy);
    return merged;
  }

  function messageKey(message) {
    return JSON.stringify([
      message?.role || "",
      message?.content || "",
      timestamp(message?.createdAt),
      message?.attachment?.name || "",
    ]);
  }

  function mergeChat(local, remote, base) {
    const leftTime = timestamp(local.updatedAt);
    const rightTime = timestamp(remote.updatedAt);
    const chosen = latest(local, remote, leftTime, rightTime);
    const baseMessages = Array.isArray(base?.messages) ? base.messages : [];
    const leftMessages = Array.isArray(local.messages) ? local.messages : [];
    const rightMessages = Array.isArray(remote.messages) ? remote.messages : [];
    const baseKeys = new Set(baseMessages.map(messageKey));
    const removedFromLeft = baseMessages.some((message) => !leftMessages.some((item) => messageKey(item) === messageKey(message)));
    const removedFromRight = baseMessages.some((message) => !rightMessages.some((item) => messageKey(item) === messageKey(message)));

    if (removedFromLeft || removedFromRight) return clone(chosen);

    const messages = new Map();
    for (const message of [...leftMessages, ...rightMessages]) messages.set(messageKey(message), clone(message));
    const mergedMessages = [...messages.values()].sort((a, b) => timestamp(a.createdAt) - timestamp(b.createdAt)
      || String(a.role || "").localeCompare(String(b.role || ""))
      || messageKey(a).localeCompare(messageKey(b)));
    return {
      ...clone(chosen),
      messages: mergedMessages,
      createdAt: Math.min(timestamp(local.createdAt) || leftTime, timestamp(remote.createdAt) || rightTime) || timestamp(chosen.createdAt),
      updatedAt: Math.max(leftTime, rightTime),
    };
  }

  function mergeField(localValue, remoteValue, baseValue, localTime, remoteTime, hasBase) {
    if (hasBase) {
      if (same(localValue, baseValue)) return clone(remoteValue);
      if (same(remoteValue, baseValue)) return clone(localValue);
    }
    return clone(latest(localValue, remoteValue, localTime, remoteTime));
  }

  function mergeProject(local, remote, base) {
    const localTime = timestamp(local.updatedAt);
    const remoteTime = timestamp(remote.updatedAt);
    const chosen = latest(local, remote, localTime, remoteTime);
    const hasBase = base !== undefined && base !== null;
    const project = {
      id: local.id,
      name: mergeField(local.name, remote.name, base?.name, localTime, remoteTime, hasBase),
      html: mergeField(local.html, remote.html, base?.html, localTime, remoteTime, hasBase),
      css: mergeField(local.css, remote.css, base?.css, localTime, remoteTime, hasBase),
      js: mergeField(local.js, remote.js, base?.js, localTime, remoteTime, hasBase),
      database: mergeField(local.database, remote.database, base?.database, localTime, remoteTime, hasBase),
      createdAt: Math.min(timestamp(local.createdAt) || localTime, timestamp(remote.createdAt) || remoteTime) || timestamp(chosen.createdAt),
      updatedAt: Math.max(localTime, remoteTime),
    };

    const localContext = local.context && typeof local.context === "object" ? local.context : {};
    const remoteContext = remote.context && typeof remote.context === "object" ? remote.context : {};
    const baseContext = base?.context && typeof base.context === "object" ? base.context : {};
    project.context = {
      memory: mergeField(localContext.memory || "", remoteContext.memory || "", baseContext.memory || "", localTime, remoteTime, hasBase),
      notes: mergeCollection(localContext.notes, remoteContext.notes, baseContext.notes, mergeContextItem, descendingUpdated),
      files: mergeCollection(localContext.files, remoteContext.files, baseContext.files, mergeContextItem, descendingCreated),
    };

    project.checkpoints = mergeCollection(local.checkpoints, remote.checkpoints, base?.checkpoints, mergeContextItem, descendingCreated);
    return project;
  }

  function mergeContextItem(local, remote, base) {
    const localTime = timestamp(local.updatedAt || local.createdAt);
    const remoteTime = timestamp(remote.updatedAt || remote.createdAt);
    if (base) {
      const merged = { ...clone(latest(local, remote, localTime, remoteTime)) };
      for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
        if (same(local[key], base[key])) merged[key] = clone(remote[key]);
        else if (same(remote[key], base[key])) merged[key] = clone(local[key]);
      }
      if (local.updatedAt != null || remote.updatedAt != null) merged.updatedAt = Math.max(localTime, remoteTime);
      return merged;
    }
    return clone(latest(local, remote, localTime, remoteTime));
  }

  function descendingUpdated(left, right) {
    return timestamp(right.updatedAt || right.createdAt) - timestamp(left.updatedAt || left.createdAt);
  }

  function descendingCreated(left, right) {
    return timestamp(right.createdAt) - timestamp(left.createdAt);
  }

  function mergeMemory(local, remote, base) {
    const left = typeof local.memory === "string" ? local.memory : "";
    const right = typeof remote.memory === "string" ? remote.memory : "";
    const previous = typeof base?.memory === "string" ? base.memory : "";
    const leftTime = timestamp(local.memoryUpdatedAt);
    const rightTime = timestamp(remote.memoryUpdatedAt);
    let memory;
    if (base && left === previous) memory = right;
    else if (base && right === previous) memory = left;
    else if (left === right) memory = left;
    else memory = latest(left, right, leftTime, rightTime);
    const memoryUpdatedAt = memory === left && memory === right
      ? Math.max(leftTime, rightTime)
      : memory === left ? leftTime : rightTime;
    return { memory, memoryUpdatedAt };
  }

  function normalizeForMerge(value) {
    const source = value && typeof value === "object" ? value : {};
    return {
      chats: Array.isArray(source.chats) ? source.chats : [],
      projects: Array.isArray(source.projects) ? source.projects : [],
      memory: typeof source.memory === "string" ? source.memory : "",
      memoryUpdatedAt: timestamp(source.memoryUpdatedAt),
    };
  }

  function mergeSyncData({ local: localInput, remote: remoteInput, base: baseInput = null } = {}) {
    const local = normalizeForMerge(localInput);
    const remote = normalizeForMerge(remoteInput);
    const base = baseInput == null ? null : normalizeForMerge(baseInput);
    const chats = mergeCollection(local.chats, remote.chats, base?.chats, mergeChat, descendingUpdated);
    const projects = mergeCollection(local.projects, remote.projects, base?.projects, mergeProject, descendingUpdated);
    const projectIds = new Set(projects.map((project) => project.id));
    const cleanChats = chats.map((chat) => ({
      ...chat,
      projectId: projectIds.has(chat.projectId) ? chat.projectId : null,
    }));
    const memory = mergeMemory(local, remote, base);
    return { chats: cleanChats, projects, ...memory };
  }

  function sameSyncData(left, right) {
    return same(normalizeForMerge(left), normalizeForMerge(right));
  }

  return { mergeSyncData, sameSyncData };
});
