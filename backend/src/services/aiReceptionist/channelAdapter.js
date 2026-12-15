/**
 * Abstract ChannelAdapter enabling future channels (Zalo OA, Messenger)
 * without calling external messaging APIs in this phase.
 */
class ChannelAdapter {
  constructor(channelName = 'web') {
    this.channelName = channelName;
  }

  normalizeInbound(rawInput = {}) {
    return {
      channel: this.channelName,
      message: String(rawInput.message || rawInput.question || rawInput.text || '')
        .trim()
        .slice(0, 500),
      sessionId: String(rawInput.sessionId || '').trim(),
      user: rawInput.user || null,
    };
  }

  formatOutbound(result = {}) {
    return result;
  }
}

class WebChannelAdapter extends ChannelAdapter {
  constructor() {
    super('web');
  }
}

const adapters = {
  web: new WebChannelAdapter(),
};

function getChannelAdapter(channel = 'web') {
  return adapters[channel] || adapters.web;
}

module.exports = {
  ChannelAdapter,
  WebChannelAdapter,
  getChannelAdapter,
};
