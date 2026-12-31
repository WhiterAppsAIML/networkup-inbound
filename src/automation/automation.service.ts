import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module';

export interface CreateAutomationDto {
  name: string;
  sourcePostUrl: string;
  actionWords?: string[];
  connectionNoteTemplate?: string;
  messageTemplate: string;
  senderAccountId: string;
  workspaceId: string;
}

export interface UpdateAutomationDto {
  name?: string;
  sourcePostUrl?: string;
  actionWords?: string[];
  connectionNoteTemplate?: string;
  messageTemplate?: string;
  senderAccountId?: string;
  status?: 'DRAFT' | 'ACTIVE' | 'PAUSED';
}

export interface UpdateStatusDto {
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED';
}

export interface AutomationAnalytics {
  totalAutomations: number;
  activeAutomations: number;
  pausedAutomations: number;
  draftAutomations: number;
  totalLeads: number;
  leadsByState: Record<string, number>;
  connectionsSent: number;
  messagesSent: number;
  repliesReceived: number;
  connectionRate: number;
  replyRate: number;
}

@Injectable()
export class AutomationService {
  constructor(private readonly prisma: PrismaService) {}

  private validateLinkedInPostUrl(url: string): boolean {
    const patterns = [
      /^https:\/\/www\.linkedin\.com\/posts\/[^/]+\/activity-\d+/,
      /^https:\/\/www\.linkedin\.com\/feed\/update\/urn:li:activity:\d+/,
      /^https:\/\/www\.linkedin\.com\/feed\/update\/activity:\d+/,
    ];
    return patterns.some((p) => p.test(url));
  }

  private validateConnectionNote(template?: string): void {
    if (template && template.length > 300) {
      throw new BadRequestException('Connection note exceeds 300 character limit');
    }
  }

  async create(dto: CreateAutomationDto) {
    if (!this.validateLinkedInPostUrl(dto.sourcePostUrl)) {
      throw new BadRequestException('Invalid LinkedIn post URL format');
    }
    this.validateConnectionNote(dto.connectionNoteTemplate);

    const senderAccount = await this.prisma.senderAccount.findUnique({
      where: { id: dto.senderAccountId },
    });
    if (!senderAccount) {
      throw new NotFoundException('Sender account not found');
    }

    return this.prisma.automation.create({
      data: {
        name: dto.name,
        sourcePostUrl: dto.sourcePostUrl,
        actionWords: dto.actionWords || [],
        connectionNoteTemplate: dto.connectionNoteTemplate,
        messageTemplate: dto.messageTemplate,
        senderAccountId: dto.senderAccountId,
        workspaceId: dto.workspaceId,
      },
    });
  }

  async findAll() {
    return this.prisma.automation.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        senderAccount: { select: { id: true, displayName: true } },
        _count: { select: { leads: true } },
      },
    });
  }

  async findOne(id: string) {
    const automation = await this.prisma.automation.findUnique({
      where: { id },
      include: {
        senderAccount: { select: { id: true, displayName: true, status: true } },
        leads: {
          select: { id: true, state: true, connectionStatus: true, firstName: true, lastName: true },
        },
      },
    });

    if (!automation) {
      throw new NotFoundException(`Automation ${id} not found`);
    }

    return automation;
  }

  async update(id: string, dto: UpdateAutomationDto) {
    await this.findOne(id);

    if (dto.sourcePostUrl && !this.validateLinkedInPostUrl(dto.sourcePostUrl)) {
      throw new BadRequestException('Invalid LinkedIn post URL format');
    }
    if (dto.connectionNoteTemplate !== undefined) {
      this.validateConnectionNote(dto.connectionNoteTemplate);
    }

    return this.prisma.automation.update({
      where: { id },
      data: dto,
    });
  }

  async activate(id: string) {
    const automation = await this.findOne(id);

    if (!automation.messageTemplate) {
      throw new BadRequestException('Message template is required');
    }
    if (automation.senderAccount.status !== 'HEALTHY') {
      throw new BadRequestException('Sender account is not healthy');
    }

    return this.prisma.automation.update({
      where: { id },
      data: { status: 'ACTIVE' },
    });
  }

  async pause(id: string) {
    await this.findOne(id);
    return this.prisma.automation.update({
      where: { id },
      data: { status: 'PAUSED' },
    });
  }

  async getReview(id: string) {
    const automation = await this.findOne(id);
    return {
      id: automation.id,
      name: automation.name,
      sourcePostUrl: automation.sourcePostUrl,
      actionWords: automation.actionWords,
      connectionNoteTemplate: automation.connectionNoteTemplate,
      messageTemplate: automation.messageTemplate,
      senderAccount: automation.senderAccount,
      status: automation.status,
      createdAt: automation.createdAt,
    };
  }

  async remove(id: string) {
    await this.findOne(id);
    return this.prisma.automation.delete({ where: { id } });
  }

  async getAnalytics(): Promise<AutomationAnalytics> {
    const [
      totalAutomations,
      activeAutomations,
      pausedAutomations,
      draftAutomations,
      totalLeads,
      leadsByState,
      connectionsSent,
      messagesSent,
      repliesReceived,
    ] = await Promise.all([
      this.prisma.automation.count(),
      this.prisma.automation.count({ where: { status: 'ACTIVE' } }),
      this.prisma.automation.count({ where: { status: 'PAUSED' } }),
      this.prisma.automation.count({ where: { status: 'DRAFT' } }),
      this.prisma.lead.count(),
      this.prisma.lead.groupBy({ by: ['state'], _count: { state: true } }),
      this.prisma.leadEvent.count({ where: { eventType: 'CONNECTION_SENT' } }),
      this.prisma.leadEvent.count({ where: { eventType: 'MESSAGE_SENT' } }),
      this.prisma.leadEvent.count({ where: { eventType: 'REPLY_DETECTED' } }),
    ]);

    const leadsByStateObj: Record<string, number> = {};
    for (const item of leadsByState) {
      leadsByStateObj[item.state] = item._count.state;
    }

    const connectionRate = totalLeads > 0 ? (connectionsSent / totalLeads) * 100 : 0;
    const replyRate = messagesSent > 0 ? (repliesReceived / messagesSent) * 100 : 0;

    return {
      totalAutomations,
      activeAutomations,
      pausedAutomations,
      draftAutomations,
      totalLeads,
      leadsByState: leadsByStateObj,
      connectionsSent,
      messagesSent,
      repliesReceived,
      connectionRate: Math.round(connectionRate * 100) / 100,
      replyRate: Math.round(replyRate * 100) / 100,
    };
  }

  async updateStatus(id: string, status: 'DRAFT' | 'ACTIVE' | 'PAUSED') {
    await this.findOne(id);

    if (status === 'ACTIVE') {
      return this.activate(id);
    }
    if (status === 'PAUSED') {
      return this.pause(id);
    }
    // For DRAFT status
    return this.prisma.automation.update({
      where: { id },
      data: { status: 'DRAFT' },
    });
  }
}