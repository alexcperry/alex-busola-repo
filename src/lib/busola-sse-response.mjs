/** Collect central OpenAI-compatible SSE into one terminal response. Nothing
 * from this transport is delivered to the traveler before normal validation. */
export async function collectSandboxSSE(response, signal, {onContentSnapshot,validateModel} = {}) {
  if (!response.body) throw new Error('stream_body');
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '', content = '', model, finish, completed = false, bytes = 0, events = 0,contentAccepted=false;
  const tools = new Map(), shapes=[];
  // These identify the central transport/combo, never a selected model.
  const centralAliases=new Set(['omniroute','busola-ai-local-zero-cost','busola-ai-foreground-zero-cost']);
  const knownKeys=new Set(['id','object','created','model','choices','usage','error','type','message','delta','index','finish_reason','content','role','tool_calls','reasoning','reasoning_content','reasoning_details','function_call']);
  const keys=value=>value&&typeof value==='object'?Object.keys(value).filter(key=>knownKeys.has(key)).slice(0,16):[];
  const aborted = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', aborted, { once: true });
  async function event(frame) {
    if (++events > 4096) throw new Error('stream_limit');
    const lines = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, ''));
    if (!lines.length) return;
    const data = lines.join('\n');
    if (data === '[DONE]') { completed = true; return; }
    if (completed) throw new Error('stream_after_done');
    let value; try { value = JSON.parse(data); } catch { throw new Error('stream_json'); }
    const shape={keys:keys(value),...(typeof value?.model==='string'&&/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(value.model)?{model:value.model}:{}),choices:Array.isArray(value?.choices)?value.choices.slice(0,2).map(choice=>({keys:keys(choice),index:Number.isInteger(choice?.index)?choice.index:typeof choice?.index,deltaKeys:keys(choice?.delta),finishReason:['stop','length','tool_calls','content_filter',null].includes(choice?.finish_reason)?choice.finish_reason:typeof choice?.finish_reason})):typeof value?.choices};
    shapes.push(shape);if(shapes.length>8)shapes.shift();
    if(value?.error){
      const upstream=value.error;
      const explicitStatuses=upstream&&typeof upstream==='object'?[upstream.status,upstream.statusCode,upstream.code].filter(value=>typeof value==='number'):[];
      const conflictingStatus=explicitStatuses.some(value=>value!==503);
      const unavailable=!conflictingStatus&&(explicitStatuses.includes(503)||['UNAVAILABLE','service_unavailable','heap_pressure'].includes(upstream?.code));
      const failure=new Error('stream_error');
      // Only an explicit temporary upstream outage before any accepted frame
      // can be replayed. Raw provider text never crosses this boundary.
      if(unavailable&&!contentAccepted&&!tools.size)failure.retryableUpstreamStatus=503;
      throw failure;
    }
    if (!value || !Array.isArray(value.choices) || value.choices.length > 1) throw new Error('stream_shape');
    if (value.model !== undefined) {
      if(typeof value.model!=='string'||!/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(value.model))throw new Error('stream_model');
      const priorActual=model&&!centralAliases.has(model),nextAlias=centralAliases.has(value.model);
      const emptyMetadata=value.choices.every(choice=>choice?.delta&&typeof choice.delta==='object'&&!Array.isArray(choice.delta)&&Object.keys(choice.delta).length===0);
      // A central empty footer may label its envelope without changing the
      // model that produced the buffered answer. It cannot lend that exemption
      // to content, tool arguments or reasoning from another stream.
      if(nextAlias&&priorActual){if(!emptyMetadata)throw new Error('stream_model');}
      else {if(priorActual&&model!==value.model&&(content.length||tools.size))throw new Error('stream_model');model=value.model;}
    }
    validateModel?.(model);
    if (!value.choices.length) return;
    const choice = value.choices[0];
    if (choice.index !== undefined && choice.index !== 0) throw new Error('stream_choice');
    const delta = choice.delta;
    if (!delta || typeof delta !== 'object' || Array.isArray(delta) || delta.function_call || (delta.role !== undefined && delta.role !== 'assistant')) throw new Error('stream_delta');
    if (finish && (delta.content || delta.tool_calls)) throw new Error('stream_after_finish');
    if (delta.content !== undefined && delta.content !== null) {
      if (typeof delta.content !== 'string') throw new Error('stream_content');
      content += delta.content;
    }
    // Reasoning and vendor metadata are intentionally never retained.
    if (delta.tool_calls !== undefined) {
      if (!Array.isArray(delta.tool_calls)) throw new Error('stream_tools');
      if(contentAccepted&&delta.tool_calls.length)throw new Error('stream_tools');
      for (const part of delta.tool_calls) {
        if (!Number.isInteger(part.index) || part.index < 0 || part.index > 1) throw new Error('stream_tools');
        const call = tools.get(part.index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (part.type !== undefined && part.type !== 'function') throw new Error('stream_tools');
        if (part.id !== undefined) { if (typeof part.id !== 'string') throw new Error('stream_tools'); call.id += part.id; }
        if (part.function !== undefined) {
          if (!part.function || typeof part.function !== 'object') throw new Error('stream_tools');
          for (const key of ['name', 'arguments']) if (part.function[key] !== undefined) { if (typeof part.function[key] !== 'string') throw new Error('stream_tools'); call.function[key] += part.function[key]; }
        }
        tools.set(part.index, call);
      }
    }
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      if (finish || !['stop', 'tool_calls', 'length'].includes(choice.finish_reason)) throw new Error('stream_finish');
      finish = choice.finish_reason;
    }
    // A consumer can inspect only content, never reasoning/tool arguments. It
    // explicitly acknowledges a fully validated immutable application frame.
    if(onContentSnapshot&&!tools.size)contentAccepted=(await onContentSnapshot({content,model}))===true||contentAccepted;
  }
  try {
    while (true) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) { buffer += decoder.decode(); break; }
      bytes += chunk.value.byteLength;
      if (bytes > 512000) throw new Error('stream_limit');
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index); buffer = buffer.slice(boundary.index + boundary[0].length); await event(frame);
      }
      if (completed) break;
    }
    if (buffer.trim()) await event(buffer);
    if (!finish || (!content.trim() && !tools.size)) throw new Error('stream_incomplete');
    return { ...(model&&!centralAliases.has(model) ? { model } : {}), choices: [{ finish_reason: finish, message: { role: 'assistant', content, ...(tools.size ? { tool_calls: [...tools.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call) } : {}) } }] };
  } catch(error) {
    const allowed=new Set(['stream_body','stream_limit','stream_after_done','stream_json','stream_shape','stream_error','stream_model','stream_choice','stream_delta','stream_after_finish','stream_content','stream_tools','stream_finish','stream_incomplete']);
    const diagnostic=new Error(allowed.has(error?.message)?error.message:'stream_transport');diagnostic.streamShapes=shapes;if(error?.retryableUpstreamStatus===503&&!contentAccepted&&!tools.size)diagnostic.retryableUpstreamStatus=503;throw diagnostic;
  } finally {
    signal?.removeEventListener('abort', aborted);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
