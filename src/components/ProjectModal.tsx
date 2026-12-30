import React, { useEffect, useState } from 'react';
import { Folder, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useSafeBackdropClose } from '../utils/modalBackdrop';

export const ProjectModal: React.FC = () => {
  const modalState = useAppStore((s) => s.projectModalState);
  const projects = useAppStore((s) => s.projects);

  const closeProjectModal = useAppStore((s) => s.closeProjectModal);
  const createProject = useAppStore((s) => s.createProject);
  const updateProject = useAppStore((s) => s.updateProject);

  const editingProject =
    modalState?.mode === 'edit'
      ? projects.find((p) => p.id === modalState.projectId) ?? null
      : null;

  const [projectName, setProjectName] = useState('');

  useEffect(() => {
    if (!modalState) return;
    if (editingProject) {
      setProjectName(editingProject.name);
    } else {
      setProjectName('');
    }
  }, [modalState, editingProject]);

  useEffect(() => {
    if (!modalState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeProjectModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalState, closeProjectModal]);

  const backdropProps = useSafeBackdropClose(Boolean(modalState), closeProjectModal);

  if (!modalState) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = projectName.trim() || 'Untitled Project';
    if (modalState.mode === 'edit' && editingProject) {
      await updateProject(editingProject.id, { name: cleanName });
    } else {
      await createProject(cleanName);
    }
  };

  return (
    <div
      {...backdropProps}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSave(e)}
        className="w-full max-w-md rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-5 py-3.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Folder className="w-4 h-4 text-ink" />
            <h2 className="text-sm font-semibold text-ink">
              {modalState.mode === 'edit' ? 'Rename Project' : 'New Project'}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeProjectModal}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-2.5 bg-surface">
          <label className="block text-xs font-semibold text-ink">Project Name</label>
          <input
            type="text"
            autoFocus
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="e.g. Protein Design Workspace"
            className="w-full rounded-pill bg-sage-subtle border border-sage-hairline px-3.5 py-2 text-xs text-ink focus:outline-none focus:border-ink"
          />
          <p className="text-[11.5px] text-muted leading-relaxed">
            Organize chats and multi-agent squads together. Drag items into this folder or use its + button to add a Squad or Chat.
          </p>
        </div>

        <div className="px-5 py-3.5 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={closeProjectModal}
            className="px-3.5 py-1.5 rounded-pill text-xs text-muted hover:text-ink transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors"
          >
            {modalState.mode === 'edit' ? 'Save' : 'Create Project'}
          </button>
        </div>
      </form>
    </div>
  );
};
