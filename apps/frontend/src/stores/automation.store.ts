import { create } from 'zustand';
import { apiClient } from '../lib/api-client';

export type WorkflowStatus = 'ACTIVE' | 'INACTIVE';

export interface WorkflowCard {
  id: string;
  name: string;
  cron?: string;
  status: WorkflowStatus;
}

interface AutomationState {
  workflows: WorkflowCard[];
  fetchWorkflows: () => Promise<void>;
  toggleWorkflow: (id: string) => void;
  setWorkflowStatus: (id: string, status: WorkflowStatus) => void;
  triggerManualRun: (id: string) => Promise<{ executionId: string; status: string }>;
}

export const useAutomationStore = create<AutomationState>((set: any) => ({
  workflows: [],
  fetchWorkflows: async () => {
    const res = await apiClient.get('/automation/workflows');
    const rows = Array.isArray(res.data) ? res.data : [];
    set({
      workflows: rows.map((w: any) => ({
        id: w.id,
        name: w.name,
        cron: w.trigger,
        status: w.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
      })),
    });
  },
  toggleWorkflow: (id: string) =>
    set((state: AutomationState) => ({
      workflows: state.workflows.map((w: WorkflowCard) =>
        w.id === id ? { ...w, status: w.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' } : w,
      ),
    })),
  setWorkflowStatus: (id: string, status: WorkflowStatus) =>
    set((state: AutomationState) => ({
      workflows: state.workflows.map((w: WorkflowCard) => (w.id === id ? { ...w, status } : w)),
    })),
  triggerManualRun: async (id: string) => {
    const res = await apiClient.post(`/automation/workflows/${id}/trigger`);
    return {
      executionId: res.data?.workflowId || id,
      status: res.data?.status || 'EXECUTED',
    };
  },
}));
