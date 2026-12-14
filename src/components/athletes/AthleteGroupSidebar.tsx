import { useState, useMemo, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenuCheckboxItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  User,
  UserPlus,
  UserCheck,
  Users,
  Loader2,
  LayoutGrid,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Athlete, AthleteGroup, getAthleteDisplayName } from '@/types/athlete';
import type { CoachFilter, OrgCoach } from '@/hooks/useOrgCoaches';

// ── Props ─────────────────────────────────────────────────────────────────────

interface AthleteGroupSidebarProps {
  /** Athletes still loading — a spinner instead of "No athletes yet" */
  loading?: boolean;
  groups: AthleteGroup[];
  athletes: Athlete[];
  archivedAthletes: Athlete[];
  selectedAthleteId: string | null;
  onSelectAthlete: (athleteId: string) => void;
  onCreateGroup: (name: string) => void;
  onUpdateGroup: (id: string, name: string) => void;
  onDeleteGroup: (id: string) => void;
  onAddAthleteToGroup: (groupId: string) => void;
  /** Puts the athlete into the group, or takes them out of it */
  onToggleAthleteGroup: (athleteId: string, groupId: string) => void;
  getAthletesByGroup: (groupId: string) => Athlete[];
  onCreateAthlete: () => void;
  onDeleteAthlete: (athleteId: string) => void;
  onArchiveAthlete: (athleteId: string) => void;
  onUnarchiveAthlete: (athleteId: string) => void;
  /** Opens the overview (squad dashboard) of the athletes shown — the selected group, My athletes or All */
  onShowOverview?: () => void;
  /** The group whose athletes are shown (lifted from AthleteDatabase); null = My athletes / All */
  selectedGroupId?: string | null;
  /** A group pill clicked (null = back to My athletes / All) */
  onSelectGroup?: (groupId: string | null) => void;
  /** Organization with several coaches: "My athletes / All" and assigning coaches */
  coachAssignment?: CoachAssignment;
}

interface CoachAssignment {
  coaches: OrgCoach[];
  filter: CoachFilter;
  /** "My athletes / All" — for owners (coaches only reach their own athletes) */
  showFilter: boolean;
  onFilterChange: (filter: CoachFilter) => void;
  onToggleCoach: (athleteId: string, coachId: string) => void;
}

// ── Athlete row ────────────────────────────────────

interface AthleteRowProps {
  athlete: Athlete;
  groups: AthleteGroup[];
  selectedAthleteId: string | null;
  onSelectAthlete: (id: string) => void;
  onToggleAthleteGroup: (athleteId: string, groupId: string) => void;
  onArchiveAthlete: (id: string) => void;
  onDeleteAthlete: (id: string) => void;
  coachAssignment?: CoachAssignment;
  compact?: boolean;
}

function AthleteRow({
  athlete, groups, selectedAthleteId,
  onSelectAthlete, onToggleAthleteGroup, onArchiveAthlete, onDeleteAthlete,
  coachAssignment, compact = false,
}: AthleteRowProps) {
  const assignedCoaches = coachAssignment
    ? coachAssignment.coaches.filter(c => athlete.coachIds?.includes(c.userId))
    : [];
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        className={cn(
          'flex-1 justify-start gap-2 h-8',
          selectedAthleteId === athlete.id && 'bg-accent',
          compact && 'ml-6',
        )}
        onClick={() => onSelectAthlete(athlete.id)}
      >
        <User className="h-3 w-3 shrink-0" />
        <span className="truncate">{getAthleteDisplayName(athlete)}</span>
        {assignedCoaches.length > 0 && (
          <span
            className="ml-auto shrink-0 text-[10px] font-medium text-muted-foreground"
            title={assignedCoaches.map(c => c.label).join(', ')}
          >
            {assignedCoaches.map(c => c.initials).join(' · ')}
          </span>
        )}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0">
            <MoreHorizontal className="h-3 w-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {coachAssignment && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <UserCheck className="h-4 w-4 mr-2" />
                Coaches
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {coachAssignment.coaches.map(c => (
                  <DropdownMenuCheckboxItem
                    key={c.userId}
                    checked={athlete.coachIds?.includes(c.userId) ?? false}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={() => coachAssignment.onToggleCoach(athlete.id, c.userId)}
                  >
                    {c.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {groups.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <FolderOpen className="h-4 w-4 mr-2" />
                Groups
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {groups.map(g => (
                  <DropdownMenuCheckboxItem
                    key={g.id}
                    checked={athlete.groupIds.includes(g.id)}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={() => onToggleAthleteGroup(athlete.id, g.id)}
                  >
                    {g.name}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuItem onClick={() => onArchiveAthlete(athlete.id)}>
            <Archive className="h-4 w-4 mr-2" />
            Archive Athlete
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onDeleteAthlete(athlete.id)} className="text-destructive">
            <Trash2 className="h-4 w-4 mr-2" />
            Delete Athlete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// ── Archive section (shared) ──────────────────────────────────────────────────

interface ArchiveSectionProps {
  archivedAthletes: Athlete[];
  selectedAthleteId: string | null;
  onSelectAthlete: (id: string) => void;
  onUnarchiveAthlete: (id: string) => void;
  onDeleteAthlete: (id: string) => void;
}

function ArchiveSection({
  archivedAthletes, selectedAthleteId, onSelectAthlete, onUnarchiveAthlete, onDeleteAthlete,
}: ArchiveSectionProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  return (
    <div className="pt-3 border-t mt-3">
      <Collapsible open={isExpanded} onOpenChange={setIsExpanded}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="w-full justify-start gap-2 h-9 text-muted-foreground hover:text-foreground">
            {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            <Archive className="h-4 w-4" />
            <span>Archive</span>
            <span className="ml-auto text-xs">({archivedAthletes.length})</span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="ml-6 space-y-1 mt-1">
            {archivedAthletes.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2 px-2">No archived athletes</p>
            ) : (
              archivedAthletes.map(athlete => (
                <div key={athlete.id} className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className={cn(
                      'flex-1 justify-start gap-2 h-8 text-muted-foreground',
                      selectedAthleteId === athlete.id && 'bg-accent text-accent-foreground',
                    )}
                    onClick={() => onSelectAthlete(athlete.id)}
                  >
                    <User className="h-3 w-3" />
                    <span className="truncate">{getAthleteDisplayName(athlete)}</span>
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0">
                        <MoreHorizontal className="h-3 w-3" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => onUnarchiveAthlete(athlete.id)}>
                        <RotateCcw className="h-4 w-4 mr-2" />
                        Restore Athlete
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => onDeleteAthlete(athlete.id)} className="text-destructive">
                        <Trash2 className="h-4 w-4 mr-2" />
                        Delete Permanently
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ))
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

const pillClass = (active: boolean) => cn(
  'inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-xs font-medium transition-colors',
  active
    ? 'bg-primary text-primary-foreground border-primary'
    : 'text-muted-foreground hover:text-foreground',
);

export function AthleteGroupSidebar({
  loading = false,
  groups,
  athletes,
  archivedAthletes,
  selectedAthleteId,
  onSelectAthlete,
  onCreateGroup,
  onUpdateGroup,
  onDeleteGroup,
  onAddAthleteToGroup,
  onToggleAthleteGroup,
  getAthletesByGroup,
  onCreateAthlete,
  onDeleteAthlete,
  onArchiveAthlete,
  onUnarchiveAthlete,
  selectedGroupId = null,
  onSelectGroup,
  onShowOverview,
  coachAssignment,
}: AthleteGroupSidebarProps) {
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [editingGroup, setEditingGroup] = useState<AthleteGroup | null>(null);
  const [editName, setEditName] = useState('');
  const [groupPendingDelete, setGroupPendingDelete] = useState<AthleteGroup | null>(null);
  // Still shown while the dialog closes (its text would otherwise blank out during the animation)
  const lastGroupPendingDelete = useRef<AthleteGroup | null>(null);
  if (groupPendingDelete) lastGroupPendingDelete.current = groupPendingDelete;
  const shownGroupPendingDelete = groupPendingDelete ?? lastGroupPendingDelete.current;

  const selectedGroup = selectedGroupId ? groups.find(g => g.id === selectedGroupId) ?? null : null;
  const groupKey = selectedGroup?.id ?? null;

  // One alphabetical list — of the selected group, else of My athletes / All
  const sortedActiveAthletes = useMemo(
    () => athletes
      .filter(a => !a.isArchived && (!groupKey || a.groupIds.includes(groupKey)))
      .slice()
      .sort((a, b) => getAthleteDisplayName(a).localeCompare(getAthleteDisplayName(b))),
    [athletes, groupKey],
  );
  const scopedArchived = archivedAthletes.filter(a => !groupKey || a.groupIds.includes(groupKey));

  const handleCreateGroup = () => {
    if (!newGroupName.trim()) return;
    onCreateGroup(newGroupName.trim());
    setNewGroupName('');
    setShowCreateGroup(false);
  };

  const handleEditGroup = () => {
    if (!editingGroup || !editName.trim()) return;
    onUpdateGroup(editingGroup.id, editName.trim());
    setEditingGroup(null);
    setEditName('');
  };

  const sharedRowProps = {
    groups,
    selectedAthleteId,
    onSelectAthlete,
    onToggleAthleteGroup,
    onArchiveAthlete,
    onDeleteAthlete,
    coachAssignment,
  };
  const showMine = !!coachAssignment?.showFilter;
  const onlyMine = showMine && !selectedGroup && coachAssignment?.filter === 'mine';
  const scopeLabel = selectedGroup ? selectedGroup.name : onlyMine ? 'My athletes' : 'All athletes';

  const selectScope = (filter: CoachFilter) => {
    if (showMine) coachAssignment?.onFilterChange(filter);
    onSelectGroup?.(null);
  };

  return (
    <div className="h-full border rounded-lg bg-card flex flex-col">

      {/* ── Header ── */}
      <div className="p-4 border-b flex items-center justify-between shrink-0">
        <h2 className="font-semibold flex items-center gap-2">
          <Users className="h-4 w-4" />
          Athletes
        </h2>
        <Button
          variant="ghost"
          size="icon"
          onClick={onCreateAthlete}
          title={selectedGroup ? `Create athlete in ${selectedGroup.name}` : 'Create athlete'}
          data-tour="athlete-new"
        >
          <UserPlus className="h-4 w-4" />
        </Button>
      </div>

      {/* ── Which athletes: My athletes / All / a group ── */}
      <div className="px-3 pt-3 pb-2 shrink-0 flex flex-wrap gap-1.5">
        {showMine && (
          <button onClick={() => selectScope('mine')} className={pillClass(onlyMine)}>
            My athletes
          </button>
        )}
        <button onClick={() => selectScope('all')} className={pillClass(!selectedGroup && !onlyMine)}>
          All
        </button>
        {groups.map(group => {
          const active = selectedGroup?.id === group.id;
          return (
            <span key={group.id} className={cn(pillClass(active), active && 'pr-1')}>
              <button onClick={() => onSelectGroup?.(active ? null : group.id)} className="truncate max-w-[160px]">
                {group.name}
              </button>
              {active && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="rounded-full p-0.5 hover:bg-primary-foreground/20" title="Group options">
                      <ChevronDown className="h-3 w-3" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onClick={() => onAddAthleteToGroup(group.id)}>
                      <Plus className="h-4 w-4 mr-2" />
                      Create athlete in group
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => { setEditingGroup(group); setEditName(group.name); }}>
                      <Pencil className="h-4 w-4 mr-2" />
                      Rename group
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setGroupPendingDelete(group)} className="text-destructive">
                      <Trash2 className="h-4 w-4 mr-2" />
                      Delete group
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </span>
          );
        })}
        <button
          onClick={() => setShowCreateGroup(true)}
          className="inline-flex items-center justify-center h-[26px] w-[26px] rounded-full border border-dashed text-muted-foreground hover:text-foreground transition-colors"
          title="Create group"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* ── Content ── */}
      <ScrollArea className="flex-1">
        <div className="p-2 space-y-1">

          {/* Overview (squad dashboard) of the athletes shown — the selected group / My athletes / All */}
          {onShowOverview && (
            <Button
              variant="ghost"
              size="sm"
              className={cn('w-full justify-start gap-2 h-8 font-medium', !selectedAthleteId && 'bg-accent')}
              onClick={onShowOverview}
            >
              <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
              Group overview
              <span className="ml-auto truncate text-xs font-normal text-muted-foreground">{scopeLabel}</span>
            </Button>
          )}

          {loading && sortedActiveAthletes.length === 0 && scopedArchived.length === 0 ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : sortedActiveAthletes.length === 0 && scopedArchived.length === 0 ? (
            <p className="text-center py-8 text-sm text-muted-foreground">
              {selectedGroup
                ? 'No athletes in this group'
                : onlyMine ? 'No athletes assigned to you' : 'No athletes yet'}
            </p>
          ) : (
            <>
              {sortedActiveAthletes.map(athlete => (
                <AthleteRow key={athlete.id} athlete={athlete} {...sharedRowProps} />
              ))}
              <ArchiveSection
                archivedAthletes={scopedArchived}
                selectedAthleteId={selectedAthleteId}
                onSelectAthlete={onSelectAthlete}
                onUnarchiveAthlete={onUnarchiveAthlete}
                onDeleteAthlete={onDeleteAthlete}
              />
            </>
          )}

        </div>
      </ScrollArea>

      {/* ── Create Group Dialog ── */}
      <Dialog open={showCreateGroup} onOpenChange={setShowCreateGroup}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Group</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="group-name">Group Name</Label>
              <Input
                id="group-name"
                placeholder="e.g., Sprint Team, U18s"
                value={newGroupName}
                onChange={e => setNewGroupName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleCreateGroup()}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateGroup(false)}>Cancel</Button>
            <Button onClick={handleCreateGroup} disabled={!newGroupName.trim()}>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Edit Group Dialog ── */}
      <Dialog open={!!editingGroup} onOpenChange={() => setEditingGroup(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename Group</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="edit-group-name">Group Name</Label>
              <Input
                id="edit-group-name"
                value={editName}
                onChange={e => setEditName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleEditGroup()}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingGroup(null)}>Cancel</Button>
            <Button onClick={handleEditGroup} disabled={!editName.trim()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Delete Group confirmation ── */}
      <AlertDialog open={!!groupPendingDelete} onOpenChange={open => { if (!open) setGroupPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete group "{shownGroupPendingDelete?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              {(() => {
                const count = shownGroupPendingDelete ? getAthletesByGroup(shownGroupPendingDelete.id).length : 0;
                return count > 0
                  ? `The ${count} athlete${count === 1 ? '' : 's'} in it stay — only the group is removed.`
                  : 'The group is empty.';
              })()}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (groupPendingDelete) onDeleteGroup(groupPendingDelete.id); setGroupPendingDelete(null); }}
            >
              Delete group
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
