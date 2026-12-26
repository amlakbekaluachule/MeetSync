import { logger } from '../utils/logger';

interface JanusResponse {
  janus: string;
  transaction?: string;
  session_id?: number;
  sender?: number;
  data?: any;
  error?: {
    code: number;
    reason: string;
  };
}

export class JanusClient {
  private baseUrl: string;
  private sessionId?: number;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private async makeRequest(body: any): Promise<JanusResponse> {
    const response = await fetch(this.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      throw new Error(`Janus request failed: ${response.statusText}`);
    }

    return response.json() as Promise<JanusResponse>;
  }

  async createSession(): Promise<number> {
    const response = await this.makeRequest({
      janus: 'create',
      transaction: this.generateTransaction(),
    });

    if (response.janus !== 'success' || !response.data?.id) {
      throw new Error('Failed to create Janus session');
    }

    this.sessionId = response.data.id;
    logger.debug(`Created Janus session: ${this.sessionId}`);
    return this.sessionId!;
  }

  async attachPlugin(sessionId: number, plugin: string): Promise<number> {
    const response = await this.makeRequest({
      janus: 'attach',
      plugin,
      session_id: sessionId,
      transaction: this.generateTransaction(),
    });

    if (response.janus !== 'success' || !response.data?.id) {
      throw new Error('Failed to attach Janus plugin');
    }

    const handleId = response.data.id;
    logger.debug(`Attached plugin ${plugin} with handle ${handleId}`);
    return handleId;
  }

  async detachPlugin(handleId: number): Promise<void> {
    if (!this.sessionId) return;

    await this.makeRequest({
      janus: 'detach',
      session_id: this.sessionId,
      handle_id: handleId,
      transaction: this.generateTransaction(),
    });

    logger.debug(`Detached handle ${handleId}`);
  }

  async destroySession(sessionId: number): Promise<void> {
    await this.makeRequest({
      janus: 'destroy',
      session_id: sessionId,
      transaction: this.generateTransaction(),
    });

    logger.debug(`Destroyed session ${sessionId}`);
    this.sessionId = undefined;
  }

  private generateTransaction(): string {
    return Math.random().toString(36).substring(2, 15);
  }
}

