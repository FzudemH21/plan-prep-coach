import React, { useState, useMemo, useEffect, useRef } from 'react';
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Dialog, DialogPortal, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Search, Plus, ChevronUp, ChevronDown, ChevronsUpDown, X, Recycle, Pencil } from 'lucide-react';
import { cn } from "@/lib/utils";
import { ExerciseSelection, ExerciseLibraryType } from '@/types/microcycle-planning';
import { FilterState } from '@/types/exercises';
import { useCustomLibraries } from '@/contexts/CustomLibrariesContext';
import { ColumnFilter } from '@/components/exercises/ColumnFilter';
import { ExerciseDetailDialog } from '@/components/shared/ExerciseDetailDialog';
import { useToast } from '@/hooks/use-toast';
import { exerciseLibrariesOnly, isCircuitLibrary } from '@/contexts/CustomLibrariesContext';

// Define a more flexible column type for the popup
interface PopupTableColumn {
  key: string;
  label: string;
  type: 'text' | 'select' | 'multiline';
  options?: string[];
}

const LAST_LIBRARY_KEY = 'exerciseLibraryPicker.lastLibraryId';
const FILTERS_KEY = 'exerciseLibraryPicker.filtersByLibrary';
const SEARCH_ALL_KEY = 'exerciseLibraryPicker.searchAllLibraries';
/** Most rows the all-libraries list renders at once */
const SEARCH_ALL_LIMIT = 200;

type SavedLibraryFilters = Record<string, {
  columnFilters: Record<string, string[]>;
  sortColumn: string | null;
  sortDirection: 'asc' | 'desc';
}>;

const readSavedFilters = (): SavedLibraryFilters => {
  try { return JSON.parse(localStorage.getItem(FILTERS_KEY) || '{}') as SavedLibraryFilters; } catch { return {}; }
};

/** The picker's "Circuits" entry (every circuit of every library) — not a library id */
const CIRCUITS_TAB = '__circuits__';

interface ExerciseLibraryPopupProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectExercises: (exercises: ExerciseSelection[]) => void;
  selectedExerciseIds: string[];
  /** No longer called — a new exercise is added to the open library and selected in the picker */
  onExerciseCreated?: (exercise: ExerciseSelection) => void;
  singleSelect?: boolean;
  title?: string;
  defaultLibraryId?: string; // Pre-select this library tab when the popup opens
}

export function ExerciseLibraryPopup({
  isOpen,
  onClose,
  onSelectExercises,
  selectedExerciseIds,
  singleSelect = false,
  title,
  defaultLibraryId,
}: ExerciseLibraryPopupProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [activeTab, setActiveTab] = useState<string>('');
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false);
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [filterState, setFilterState] = useState<FilterState>({
    search: '',
    columnFilters: {},
    sortColumn: null,
    sortDirection: 'asc'
  });
  // The library the column filters / sort in filterState belong to — another library never sees them
  // (not even for the moment between switching and its own filters being restored)
  const [filtersLibraryId, setFiltersLibraryId] = useState<string>('');
  const [searchTimeout, setSearchTimeout] = useState<NodeJS.Timeout | null>(null);
  // Search every library at once (flat list: name + library) — remembered per browser
  const [searchAllLibraries, setSearchAllLibraries] = useState<boolean>(() => {
    try { return localStorage.getItem(SEARCH_ALL_KEY) === '1'; } catch { return false; }
  });
  const toggleSearchAllLibraries = (on: boolean) => {
    setSearchAllLibraries(on);
    try { localStorage.setItem(SEARCH_ALL_KEY, on ? '1' : '0'); } catch { /* unavailable */ }
  };
  const [isNewExerciseDialogOpen, setIsNewExerciseDialogOpen] = useState(false);
  const [newExerciseName, setNewExerciseName] = useState('');
  // An existing exercise opened in the editor (pencil in its row)
  const [editingExercise, setEditingExercise] = useState<{ id: string; libraryId: string; name: string } | null>(null);

  const { libraries, addExerciseToLibrary } = useCustomLibraries();
  const { toast } = useToast();
  // Exercise libraries only — circuits (of every library, also the circuit library) are under "Circuits"
  const exerciseLibraries = useMemo(() => exerciseLibrariesOnly(libraries), [libraries]);
  const allCircuits = useMemo(() => libraries
    .flatMap(lib => (lib.circuits ?? []).map(circuit => ({ circuit, libraryId: lib.id, libraryName: isCircuitLibrary(lib) ? undefined : lib.name })))
    .sort((a, b) => a.circuit.name.localeCompare(b.circuit.name)), [libraries]);
  const onCircuitsTab = activeTab === CIRCUITS_TAB;

  // When the popup opens: the caller's default library if given, otherwise the library the
  // coach last had open in this picker (remembered per browser), otherwise the first one.
  // Only when it opens (or the open library is gone) — not on every library change: adding an
  // exercise changes the libraries, and the picker jumped back to the default library (the new
  // exercise was gone until the coach switched libraries and cleared the filters)
  const openedRef = useRef(false);
  useEffect(() => {
    if (!isOpen) { openedRef.current = false; return; }
    if (exerciseLibraries.length === 0) return;
    const exists = (id: string | null | undefined): id is string => !!id && exerciseLibraries.some(lib => lib.id === id);
    if (openedRef.current && (exists(activeTab) || activeTab === CIRCUITS_TAB)) return;
    openedRef.current = true;
    let lastUsed: string | null = null;
    try { lastUsed = localStorage.getItem(LAST_LIBRARY_KEY); } catch { /* unavailable */ }
    const target = exists(defaultLibraryId) ? defaultLibraryId : exists(lastUsed) ? lastUsed : exerciseLibraries[0].id;
    setActiveTab(target);
  }, [isOpen, defaultLibraryId, exerciseLibraries, activeTab]);
  // A new exercise to show when its library opens: its name searched, no column filters hiding it
  const revealRef = useRef<{ libraryId: string; name: string } | null>(null);

  // Remember the library in use so "Add exercises" reopens it next time
  useEffect(() => {
    if (!isOpen || !activeTab || activeTab === CIRCUITS_TAB) return;
    try { localStorage.setItem(LAST_LIBRARY_KEY, activeTab); } catch { /* unavailable */ }
  }, [isOpen, activeTab]);

  // Prepare data for all libraries using CustomLibrariesContext
  const allLibraries = useMemo(() => {
    const result: Record<string, any> = {};
    
    exerciseLibraries.forEach(lib => {
      result[lib.id] = {
        name: lib.name,
        columns: lib.columns.map(col => ({
          key: col.id,
          label: col.name,
          type: col.type,
          options: col.options
        })),
        data: lib.exercises.map(ex => ({
          id: ex.id,
          ...ex.data,
          library: lib.id
        }))
      };
    });

    return result;
  }, [exerciseLibraries]);

  const libraryData = useMemo(() => {
    const result: Record<string, any[]> = {};
    Object.keys(allLibraries).forEach(key => {
      result[key] = allLibraries[key].data;
    });
    return result;
  }, [allLibraries]);

  // Get column definitions based on active library
  const getColumnsForLibrary = (libraryKey: string): PopupTableColumn[] => {
    const library = allLibraries[libraryKey];
    if (!library) return [];
    
    return library.columns || [];
  };

  const currentColumns = useMemo(() => getColumnsForLibrary(activeTab), [activeTab, allLibraries]);

  // The column filters in effect: only this library's, only for columns it still has
  const activeColumnFilters = useMemo(() => {
    if (filtersLibraryId !== activeTab) return {} as Record<string, string[]>;
    const keys = new Set(currentColumns.map(c => c.key));
    return Object.fromEntries(Object.entries(filterState.columnFilters)
      .filter(([key, values]) => keys.has(key) && values.length > 0));
  }, [filterState.columnFilters, filtersLibraryId, activeTab, currentColumns]);

  // The open library's exercises matching the search
  const searchedExercises = useMemo(() => {
    const exercises: any[] = libraryData[activeTab] || [];
    const searchLower = filterState.search.trim().toLowerCase();
    if (!searchLower) return exercises;
    return exercises.filter(exercise =>
      Object.values(exercise).some(value => value && value.toString().toLowerCase().includes(searchLower)));
  }, [libraryData, activeTab, filterState.search]);

  // Column filters — exact match on the (trimmed) cell value, the same way the filter options are
  // built. A substring match made "Extension" also match "Anti-Extension". `except`: one column
  // left out (its filter options show what the OTHER filters leave, as in Excel).
  const applyColumnFilters = (rows: any[], except?: string) =>
    Object.entries(activeColumnFilters).reduce((acc, [columnKey, values]) => (columnKey === except
      ? acc
      : acc.filter(exercise => {
        const exerciseValue = exercise[columnKey];
        return exerciseValue != null && values.includes(exerciseValue.toString().trim());
      })), rows);

  // Filter and sort exercises
  const filteredAndSortedExercises = useMemo(() => {
    const filtered = applyColumnFilters(searchedExercises).slice();

    // Apply sorting
    if (filterState.sortColumn && filtersLibraryId === activeTab) {
      filtered.sort((a, b) => {
        const aValue = a[filterState.sortColumn!] || '';
        const bValue = b[filterState.sortColumn!] || '';
        const comparison = aValue.toString().localeCompare(bValue.toString(), 'de', { sensitivity: 'base' });
        return filterState.sortDirection === 'asc' ? comparison : -comparison;
      });
    }

    return filtered;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchedExercises, activeColumnFilters, filterState.sortColumn, filterState.sortDirection, filtersLibraryId, activeTab]);

  /** The rows a column's filter offers values from: search + every other column's filter */
  const filterOptionRows = useMemo(() => {
    const byColumn: Record<string, any[]> = {};
    for (const column of currentColumns) byColumn[column.key] = applyColumnFilters(searchedExercises, column.key);
    return byColumn;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentColumns, searchedExercises, activeColumnFilters]);

  /** The exercise's name: the library's first column (same rule as when adding it) */
  const exerciseNameOf = (exercise: Record<string, any>): string => {
    const library = allLibraries[exercise.library];
    const firstKey = library?.columns?.[0]?.key;
    return String((firstKey ? exercise[firstKey] : exercise.name) ?? '');
  };

  // All-libraries search: matches on the exercise name only (a flat list without columns would
  // make hits on other fields look random); names that start with the term come first
  const allLibraryMatches = useMemo(() => {
    if (!searchAllLibraries) return [];
    const term = filterState.search.trim().toLowerCase();
    if (!term) return [];
    const matches: { exercise: Record<string, any>; name: string; libraryName: string }[] = [];
    Object.values(libraryData).flat().forEach(exercise => {
      const name = exerciseNameOf(exercise);
      if (name.toLowerCase().includes(term)) {
        matches.push({ exercise, name, libraryName: allLibraries[exercise.library]?.name ?? '' });
      }
    });
    return matches.sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(term) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(term) ? 0 : 1;
      return aStarts - bStarts
        || a.name.localeCompare(b.name, 'de', { sensitivity: 'base' })
        || a.libraryName.localeCompare(b.libraryName);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchAllLibraries, filterState.search, libraryData, allLibraries]);

  // Check if search term exists in any library
  const searchExistsInAllLibraries = useMemo(() => {
    const searchTerm = filterState.search.trim();
    if (!searchTerm) return true;
    
    const allExercises = Object.values(libraryData).flat();
    return allExercises.some(exercise =>
      Object.values(exercise).some(value => 
        value && value.toString().toLowerCase().includes(searchTerm.toLowerCase())
      )
    );
  }, [libraryData, filterState.search]);

  // Handle search with smart detection for new exercises
  const handleSearchChange = (value: string) => {
    setFilterState(prev => ({ ...prev, search: value }));
    
    // Clear existing timeout
    if (searchTimeout) {
      clearTimeout(searchTimeout);
    }
    
    // Set new timeout to check if exercise exists
    if (value.trim()) {
      const timeout = setTimeout(() => {
        const allExercises = Object.values(libraryData).flat();
        const exerciseExists = allExercises.some(exercise => {
          // Get library info and find the name field
          const library = allLibraries[exercise.library];
          if (library && library.columns && library.columns.length > 0) {
            const nameField = exercise[library.columns[0].key];
            return nameField && nameField.toLowerCase() === value.toLowerCase();
          }
          
          // Fallback to common name fields
          const nameField = exercise.name || exercise.übungsname || exercise.übung || '';
          return nameField.toLowerCase() === value.toLowerCase();
        });
        
        if (!exerciseExists && value.trim().length > 2) {
          // Exercise doesn't exist, suggest creating it
          setNewExerciseName(value.trim());
        }
      }, 500);
      
      setSearchTimeout(timeout);
    }
  };

  // Column filters + sort are remembered per library (not the free-text search), and saved
  // right where they change — so switching libraries can never write one library's filters
  // into another's.
  const persistFilters = (libraryId: string, next: FilterState) => {
    if (!libraryId) return;
    const all = readSavedFilters();
    all[libraryId] = { columnFilters: next.columnFilters, sortColumn: next.sortColumn, sortDirection: next.sortDirection };
    try { localStorage.setItem(FILTERS_KEY, JSON.stringify(all)); } catch { /* unavailable */ }
  };

  const updateFilters = (next: FilterState) => {
    setFilterState(next);
    setFiltersLibraryId(activeTab);
    persistFilters(activeTab, next);
  };

  // Restore the library's saved filters whenever the picker opens or the library changes
  useEffect(() => {
    if (!isOpen || !activeTab) return;
    const saved = readSavedFilters()[activeTab];
    const reveal = revealRef.current?.libraryId === activeTab ? revealRef.current : null;
    revealRef.current = null;
    setFilterState({
      search: reveal?.name ?? '',
      columnFilters: reveal ? {} : (saved?.columnFilters ?? {}),
      sortColumn: saved?.sortColumn ?? null,
      sortDirection: saved?.sortDirection ?? 'asc',
    });
    setFiltersLibraryId(activeTab);
  }, [isOpen, activeTab]);

  // Handle sorting
  const handleSort = (columnKey: string) => {
    const newDirection = filterState.sortColumn === columnKey && filterState.sortDirection === 'asc' ? 'desc' : 'asc';
    updateFilters({ ...filterState, sortColumn: columnKey, sortDirection: newDirection });
  };

  // Handle column filtering
  const handleColumnFilter = (columnKey: string, values: string[]) => {
    const newColumnFilters = { ...activeColumnFilters };
    if (values.length === 0) {
      delete newColumnFilters[columnKey];
    } else {
      newColumnFilters[columnKey] = values;
    }
    updateFilters({ ...filterState, columnFilters: newColumnFilters });
  };

  // Clear this library's column filters (also forgets its saved ones); the search stays
  const clearAllFilters = () => {
    updateFilters({ ...filterState, columnFilters: {} });
  };

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (searchTimeout) {
        clearTimeout(searchTimeout);
      }
    };
  }, [searchTimeout]);

  const handleItemSelect = (exerciseId: string, isSelected: boolean) => {
    if (singleSelect) {
      // Radio behavior: tick one replaces the previous selection
      if (isSelected) {
        setSelectedItems(new Set([exerciseId]));
      } else {
        setSelectedItems(new Set());
      }
      return;
    }

    // Multi-select mode
    const newSelected = new Set(selectedItems);
    if (isSelected) {
      newSelected.add(exerciseId);
    } else {
      newSelected.delete(exerciseId);
    }
    setSelectedItems(newSelected);
  };

  /** The Circuits list, filtered by the search (circuit or exercise name) */
  const circuitQuery = filterState.search.trim().toLowerCase();
  const shownCircuits = circuitQuery
    ? allCircuits.filter(({ circuit }) => circuit.name.toLowerCase().includes(circuitQuery)
      || circuit.exercises.some(ex => ex.exerciseName?.toLowerCase().includes(circuitQuery)))
    : allCircuits;

  const handleConfirm = () => {
    // Search across ALL library data, not just the active tab,
    // so selections survive a tab switch before confirming.
    const allExercises = Object.values(libraryData).flat();

    const selectedExercises: ExerciseSelection[] = Array.from(selectedItems).map(id => {
      const exercise = allExercises.find(ex => ex.id === id);
      if (!exercise) throw new Error('Exercise not found');

      const library = allLibraries[exercise.library];
      let exerciseName = 'Unknown Exercise';
      if (library && library.columns && library.columns.length > 0) {
        exerciseName = exercise[library.columns[0].key] || 'Unknown Exercise';
      } else {
        exerciseName = exercise.name || 'Unknown Exercise';
      }

      return {
        id: `${exercise.library}-${id}-${Date.now()}`,
        exerciseId: id,
        exerciseName,
        library: exercise.library,
      };
    });

    onSelectExercises(selectedExercises);
    // Clear selection immediately so reopening the dialog starts fresh.
    // (The parent may close by flipping isOpen without calling handleClose,
    // which means onOpenChange never fires and selectedItems would persist.)
    setSelectedItems(new Set());
  };

  const handleClose = () => {
    setSelectedItems(new Set());
    // Filters are deliberately kept — they're restored per library on the next open
    setFilterState(prev => ({ ...prev, search: '' }));
    setNewExerciseName('');
    setIsNewExerciseDialogOpen(false);
    if (searchTimeout) {
      clearTimeout(searchTimeout);
    }
    onClose();
  };

  /** New exercise in the library that is open (name pre-filled from the search, if any) */
  const handleCreateNewExercise = () => {
    if (!activeTab) return;
    setNewExerciseName(filterState.search.trim());
    setIsNewExerciseDialogOpen(true);
  };

  /** Saved: added to the open library and ticked, so "Add Exercises" puts it into the cell */
  const handleNewExerciseSaved = (data: { name: string; data: Record<string, unknown>; videoUrl?: string; description?: string; libraryId?: string }) => {
    // The library chosen under "Assigned library" (the open one by default) — shown, with it ticked
    const lib = libraries.find(l => l.id === (data.libraryId ?? activeTab));
    if (!lib) return;
    const firstColumnId = lib.columns[0]?.id;
    const created = addExerciseToLibrary(lib.id, {
      data: { ...data.data, ...(firstColumnId ? { [firstColumnId]: data.name } : {}) },
      videoUrl: data.videoUrl || undefined,
      description: data.description || undefined,
    });
    setSelectedItems(prev => (singleSelect ? new Set([created.id]) : new Set(prev).add(created.id)));
    // Shown in its library right away, ticked: its name searched and no column filter hiding it
    // (the saved filters stay — they come back next time)
    if (lib.id !== activeTab) {
      revealRef.current = { libraryId: lib.id, name: data.name };
      setActiveTab(lib.id);
    } else {
      setFilterState(prev => ({ ...prev, search: data.name, columnFilters: {} }));
    }
    setIsNewExerciseDialogOpen(false);
    setNewExerciseName('');
    toast({ title: 'Exercise created', description: `"${data.name}" was added to ${lib.name} and is selected.` });
  };

  const activeFilterEntries = Object.entries(activeColumnFilters);
  const columnLabelOf = (key: string) => currentColumns.find(c => c.key === key)?.label ?? key;

  return (
    <Dialog open={isOpen} onOpenChange={handleClose}>
      <DialogPortal>
        {/* Custom overlay with higher z-index to darken the WorkoutSessionSheet */}
        <DialogPrimitive.Overlay
          className={cn(
            "fixed inset-0 bg-black/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
            "z-[130]"
          )}
        />
        <DialogPrimitive.Content
          className={cn(
            "fixed left-1/2 top-1/2 z-[130] grid translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg duration-200",
            "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
            "data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95",
            "data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%]",
            "data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%]",
            "sm:rounded-lg",
            "max-w-[85vw] max-h-[85vh] w-[85vw] h-[85vh] flex flex-col"
          )}
        >
          <DialogHeader>
            <DialogTitle>{title ?? (singleSelect ? 'Select Exercise' : 'Select Exercises')}</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 flex flex-col overflow-hidden">
            {/* Library Tabs */}
            <div className="space-y-3 flex-1 flex flex-col overflow-hidden">
              <div className="space-y-2 shrink-0">
                <h3 className="text-sm font-medium text-muted-foreground">Exercise Libraries</h3>
                {/* Searchable library picker — replaces the old tag row, which got
                    hard to scan once there are more than a few libraries. */}
                <Popover open={libraryPickerOpen} onOpenChange={setLibraryPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      role="combobox"
                      aria-expanded={libraryPickerOpen}
                      size="sm"
                      className="w-64 justify-between font-normal"
                    >
                      <span className="truncate">
                        {onCircuitsTab ? 'Circuits' : activeTab && allLibraries[activeTab] ? allLibraries[activeTab].name : "Select library..."}
                      </span>
                      <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-64 p-0 bg-popover" align="start">
                    <Command>
                      <CommandInput placeholder="Search libraries..." />
                      <CommandList>
                        <CommandEmpty>No library found.</CommandEmpty>
                        {allCircuits.length > 0 && (
                          <CommandGroup>
                            <CommandItem
                              value="Circuits"
                              onSelect={() => {
                                setActiveTab(CIRCUITS_TAB);
                                setLibraryPickerOpen(false);
                              }}
                            >
                              <Recycle className="h-3.5 w-3.5 mr-1.5 text-primary" />
                              Circuits
                              <span className="ml-auto text-xs text-muted-foreground">{allCircuits.length}</span>
                            </CommandItem>
                          </CommandGroup>
                        )}
                        <CommandGroup>
                          {Object.entries(allLibraries).sort(([, a], [, b]) => a.name.localeCompare(b.name)).map(([key, library]) => (
                            <CommandItem
                              key={key}
                              value={library.name}
                              onSelect={() => {
                                setActiveTab(key);
                                setLibraryPickerOpen(false);
                              }}
                            >
                              {library.name}
                              <span className="ml-auto text-xs text-muted-foreground">{library.data.length}</span>
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>
              <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value)} className="flex-1 flex flex-col overflow-hidden">
                {/* Search + filter controls */}
                <div className="flex items-center justify-between gap-4 shrink-0 mt-3">
                  <div className="flex items-center gap-3">
                    <div className="relative px-1">
                      <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                      <Input
                        placeholder={onCircuitsTab ? "Search circuits..." : searchAllLibraries ? "Search all libraries..." : "Search exercises..."}
                        value={filterState.search}
                        onChange={(e) => handleSearchChange(e.target.value)}
                        className="pl-8 pr-8 w-64"
                      />
                      {filterState.search && (
                        <button
                          type="button"
                          className="absolute right-3 top-2.5 text-muted-foreground hover:text-foreground"
                          onClick={() => handleSearchChange('')}
                          title="Clear search"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                      {!onCircuitsTab && filterState.search.trim() && !searchExistsInAllLibraries && filterState.search.trim().length > 2 && (
                        <div className="absolute top-full left-0 right-0 mt-1 bg-popover border rounded-md p-2 shadow-md z-10">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="w-full justify-start text-left"
                            onClick={handleCreateNewExercise}
                          >
                            <Plus className="h-3 w-3 mr-2" />
                            Create "{filterState.search}" as new exercise
                          </Button>
                        </div>
                      )}
                    </div>
                    {!onCircuitsTab && <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                      <Checkbox
                        checked={searchAllLibraries}
                        onCheckedChange={(checked) => toggleSearchAllLibraries(checked === true)}
                      />
                      All libraries
                    </label>}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-sm text-muted-foreground">
                      {onCircuitsTab
                        ? `${shownCircuits.length} circuit${shownCircuits.length !== 1 ? 's' : ''}`
                        : searchAllLibraries
                        ? (filterState.search.trim() ? `${allLibraryMatches.length} matches in all libraries` : '')
                        : `${filteredAndSortedExercises.length} exercises`}
                    </span>
                    {!onCircuitsTab && activeTab && allLibraries[activeTab] && (
                      <Button variant="outline" size="sm" className="gap-1.5" onClick={handleCreateNewExercise}
                        title={`Create a new exercise in ${allLibraries[activeTab].name}`}>
                        <Plus className="h-3.5 w-3.5" />New exercise
                      </Button>
                    )}
                  </div>
                </div>

                {onCircuitsTab && (
                  <div className="mt-4 flex-1 border rounded-lg overflow-y-auto max-h-[50vh]" style={{ scrollbarWidth: 'thin' }}>
                    {shownCircuits.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-8">
                        {allCircuits.length === 0 ? 'No circuits yet.' : `No circuit matches "${filterState.search}".`}
                      </p>
                    ) : (
                      <ul className="divide-y">
                        {shownCircuits.map(({ circuit, libraryId, libraryName }) => (
                          <li key={`${libraryId}-${circuit.id}`}>
                            <button
                              type="button"
                              className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-primary/5 transition-colors"
                              onClick={() => {
                                onSelectExercises([{
                                  id: `circuit-${circuit.id}-${Date.now()}`,
                                  exerciseId: circuit.id,
                                  exerciseName: circuit.name,
                                  library: libraryId,
                                  isCircuit: true,
                                  circuitId: circuit.id,
                                  circuitLibraryId: libraryId,
                                  circuitExercises: [...circuit.exercises],
                                  circuitRounds: circuit.rounds,
                                  circuitRestBetweenRounds: circuit.restBetweenRounds,
                                  circuitRestBetweenExercises: circuit.restBetweenExercises,
                                  circuitComments: circuit.comments,
                                }]);
                                handleClose();
                              }}
                            >
                              <Recycle className="h-4 w-4 text-primary shrink-0" />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium">{circuit.name}</span>
                                <span className="block truncate text-xs text-muted-foreground">
                                  {circuit.exercises.map(ex => ex.exerciseName).join(', ')}
                                </span>
                              </span>
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {circuit.exercises.length} ex.{libraryName ? ` · ${libraryName}` : ''}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {!onCircuitsTab && (
                <TabsContent value={activeTab} className="mt-4 flex-1 flex flex-col overflow-hidden">
                  {searchAllLibraries ? (
                    // Flat list across all libraries: name + the library it belongs to
                    <div className="flex-1 border rounded-lg overflow-y-auto max-h-[50vh]" style={{ scrollbarWidth: 'thin' }}>
                      {!filterState.search.trim() ? (
                        <p className="text-sm text-muted-foreground text-center py-8">
                          Type an exercise name to search all {Object.keys(allLibraries).length} libraries
                        </p>
                      ) : allLibraryMatches.length === 0 ? (
                        <div className="text-center py-8 space-y-2">
                          <p className="text-muted-foreground">No exercise named like "{filterState.search}" in any library</p>
                          {filterState.search.trim().length > 2 && (
                            <Button variant="outline" size="sm" onClick={handleCreateNewExercise}>
                              <Plus className="h-3 w-3 mr-1" />
                              Create "{filterState.search}" as new exercise
                            </Button>
                          )}
                        </div>
                      ) : (
                        <ul className="divide-y">
                          {allLibraryMatches.slice(0, SEARCH_ALL_LIMIT).map(({ exercise, name, libraryName }) => {
                            const isAlreadySelected = selectedExerciseIds.includes(exercise.id);
                            const isCurrentlySelected = selectedItems.has(exercise.id);
                            return (
                              <li key={`${exercise.library}-${exercise.id}`}>
                                <label
                                  className={cn(
                                    "group flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-muted/40",
                                    isAlreadySelected && "opacity-50 cursor-default"
                                  )}
                                >
                                  <Checkbox
                                    checked={isCurrentlySelected}
                                    disabled={isAlreadySelected}
                                    onCheckedChange={(checked) => handleItemSelect(exercise.id, checked as boolean)}
                                  />
                                  <span className="flex-1 truncate font-medium" title={name}>{name || '-'}</span>
                                  <button
                                    type="button"
                                    className="shrink-0 p-1 rounded text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-primary hover:bg-muted"
                                    title="Edit exercise"
                                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); setEditingExercise({ id: exercise.id, libraryId: exercise.library, name }); }}
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                  {isAlreadySelected && (
                                    <Badge variant="secondary" className="text-xs">Already selected</Badge>
                                  )}
                                  <Badge variant="outline" className="text-xs font-normal text-muted-foreground shrink-0">
                                    {libraryName}
                                  </Badge>
                                </label>
                              </li>
                            );
                          })}
                          {allLibraryMatches.length > SEARCH_ALL_LIMIT && (
                            <li className="px-3 py-2 text-xs text-muted-foreground text-center">
                              Showing the first {SEARCH_ALL_LIMIT} of {allLibraryMatches.length} — type more to narrow it down
                            </li>
                          )}
                        </ul>
                      )}
                    </div>
                  ) : (
                  <>
                  {/* Filters in effect in this library — visible at a glance, each removable */}
                  {activeFilterEntries.length > 0 && (
                    <div className="mb-2 flex flex-wrap items-center gap-1.5 shrink-0">
                      {activeFilterEntries.map(([key, values]) => (
                        <span key={key} className="inline-flex items-center gap-1 rounded-full bg-primary/15 text-primary px-2.5 py-0.5 text-xs">
                          <span className="font-medium">{columnLabelOf(key)}:</span>
                          <span className="max-w-[260px] truncate" title={values.join(', ')}>{values.join(', ')}</span>
                          <button
                            type="button"
                            className="rounded-full p-0.5 hover:bg-primary/20"
                            onClick={() => handleColumnFilter(key, [])}
                            title={`Remove the ${columnLabelOf(key)} filter`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                      {activeFilterEntries.length > 1 && (
                        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-muted-foreground" onClick={clearAllFilters}>
                          Clear filters
                        </Button>
                      )}
                    </div>
                  )}
                  {/* Table with sticky headers and horizontal scroll */}
                  <div className="flex-1 border rounded-lg overflow-hidden">
                    <div className="overflow-auto max-h-[50vh] relative isolate" style={{scrollbarWidth: 'thin'}}>
                      <table className="w-full min-w-[1400px] table-fixed border-separate border-spacing-0">
                        {/* Sticky Header */}
                        <thead className="bg-muted">
                          <tr>
                            <th className="px-3 py-2 text-left font-medium text-muted-foreground border-b border-border w-12 bg-muted sticky left-0 top-0 z-50">
                              <div className="flex items-center">
                                <span className="text-xs">Select</span>
                              </div>
                            </th>
                            {currentColumns.map((column) => (
                              <th
                                key={column.key}
                                className={cn(
                                  "px-3 py-2 text-left font-medium text-muted-foreground border-b border-border text-xs min-w-[120px] bg-muted sticky top-0 z-40",
                                  activeColumnFilters[column.key] && "text-primary border-b-2 border-b-primary",
                                )}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <div 
                                    className="flex items-center gap-1 cursor-pointer hover:text-foreground transition-colors"
                                    onClick={() => handleSort(column.key)}
                                  >
                                    <span className="truncate">{column.label}</span>
                                    {filterState.sortColumn === column.key && (
                                      filterState.sortDirection === 'asc' ? (
                                        <ChevronUp className="h-3 w-3 shrink-0" />
                                      ) : (
                                        <ChevronDown className="h-3 w-3 shrink-0" />
                                      )
                                    )}
                                  </div>
                                  {/* Options: what the other columns' filters (and the search) leave */}
                                  <ColumnFilter
                                    column={column as any}
                                    allData={filterOptionRows[column.key] || []}
                                    selectedValues={activeColumnFilters[column.key] || []}
                                    onSelectionChange={(values) => handleColumnFilter(column.key, values)}
                                    onSortChange={handleSort}
                                    withinModal={true}
                                  />
                                </div>
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {filteredAndSortedExercises.map((exercise) => {
                            const isAlreadySelected = selectedExerciseIds.includes(exercise.id);
                            const isCurrentlySelected = selectedItems.has(exercise.id);
                            
                            return (
                              <tr key={exercise.id} className={`group border-b hover:bg-muted/25 transition-colors ${isAlreadySelected ? 'opacity-50' : ''}`}>
                                <td className="px-3 py-2 border-r border-border bg-background sticky left-0 z-30">
                                  <Checkbox
                                    checked={isCurrentlySelected}
                                    disabled={isAlreadySelected}
                                    onCheckedChange={(checked) => 
                                      handleItemSelect(exercise.id, checked as boolean)
                                    }
                                  />
                                </td>
                                {currentColumns.map(column => (
                                  <td key={column.key} className="px-3 py-2 border-r border-border text-xs min-w-[120px]">
                                    <div className="flex items-center gap-1">
                                    <div className="max-w-[200px] truncate" title={exercise[column.key] || ''}>
                                      {column.key === currentColumns[0].key && isAlreadySelected && (
                                        <>
                                          {exercise[column.key] || '-'}
                                          <Badge variant="secondary" className="ml-2 text-xs">
                                            Already selected
                                          </Badge>
                                        </>
                                      )}
                                      {(column.key !== currentColumns[0].key || !isAlreadySelected) && (
                                        exercise[column.key] || '-'
                                      )}
                                    </div>
                                    {column.key === currentColumns[0].key && (
                                      <button
                                        type="button"
                                        className="shrink-0 p-1 rounded text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-primary hover:bg-muted"
                                        title="Edit exercise"
                                        onClick={() => setEditingExercise({ id: exercise.id, libraryId: exercise.library, name: exercise[column.key] || '' })}
                                      >
                                        <Pencil className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                    </div>
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                          {filteredAndSortedExercises.length === 0 && filterState.search.trim() && (
                            <tr>
                              <td colSpan={currentColumns.length + 1} className="text-center py-8">
                                <div className="space-y-2">
                                  <p className="text-muted-foreground">No exercises found matching "{filterState.search}"</p>
                                  {filterState.search.trim().length > 2 && (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={handleCreateNewExercise}
                                    >
                                      <Plus className="h-3 w-3 mr-1" />
                                      Create "{filterState.search}" as new exercise
                                    </Button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                          {filteredAndSortedExercises.length === 0 && !filterState.search.trim() && activeFilterEntries.length > 0 && (
                            <tr>
                              <td colSpan={currentColumns.length + 1} className="text-center py-8">
                                <div className="space-y-2">
                                  <p className="text-muted-foreground">No exercises match the current filters</p>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={clearAllFilters}
                                  >
                                    Clear filters
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  </>
                  )}
                </TabsContent>
                )}
              </Tabs>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={handleClose}>
              Cancel
            </Button>
            <Button
              onClick={handleConfirm}
              disabled={selectedItems.size === 0}
            >
              {singleSelect
                ? 'Select Exercise'
                : `Add Exercises${selectedItems.size > 0 ? ` (${selectedItems.size})` : ''}`}
            </Button>
          </DialogFooter>

          {/* Close button */}
          <DialogPrimitive.Close className="absolute right-4 top-4 z-10 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2">
            <X className="h-4 w-4" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>

          {/* New exercise — the same editor as in the exercise database, in the library that is open */}
          {isNewExerciseDialogOpen && activeTab && (
            <ExerciseDetailDialog
              isOpen={isNewExerciseDialogOpen}
              onClose={() => {
                setIsNewExerciseDialogOpen(false);
                setNewExerciseName('');
              }}
              exerciseId=""
              exerciseName={newExerciseName}
              libraryId={activeTab}
              readOnly={false}
              mode="create"
              columns={libraries.find(l => l.id === activeTab)?.columns ?? []}
              onSave={handleNewExerciseSaved}
            />
          )}

          {/* Existing exercise — Edit saves it to its library (the list updates with it) */}
          {editingExercise && (
            <ExerciseDetailDialog
              isOpen={!!editingExercise}
              onClose={() => setEditingExercise(null)}
              exerciseId={editingExercise.id}
              exerciseName={editingExercise.name}
              libraryId={editingExercise.libraryId}
              mode="edit"
              startEditing
            />
          )}
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}