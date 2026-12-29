import Dexie, { type EntityTable } from 'dexie';
import type { Project, Workspace, ThreadNode, Turn } from './types';

class BranchGuiDatabase extends Dexie {
  projects!: EntityTable<Project, 'id'>;
  workspaces!: EntityTable<Workspace, 'id'>;
  threads!: EntityTable<ThreadNode, 'id'>;
  turns!: EntityTable<Turn, 'id'>;

  constructor() {
    super('BranchGuiLocalDB');
    this.version(1).stores({
      workspaces: 'id, updatedAt',
      threads: 'id, workspaceId, parentThreadId, updatedAt',
      turns: 'id, workspaceId, threadId, index, createdAt',
    });
    this.version(2).stores({
      projects: 'id, updatedAt',
      workspaces: 'id, updatedAt',
      threads: 'id, workspaceId, parentThreadId, updatedAt',
      turns: 'id, workspaceId, threadId, index, createdAt',
    });
    this.version(3).stores({
      projects: 'id, updatedAt',
      workspaces: 'id, projectId, updatedAt',
      threads: 'id, workspaceId, parentThreadId, updatedAt',
      turns: 'id, workspaceId, threadId, index, createdAt',
    });
  }
}

export const db = new BranchGuiDatabase();
