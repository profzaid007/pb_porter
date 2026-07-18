"use client";

import Papa from "papaparse";
import { useMemo, useState } from "react";

import type { PocketBaseCollection, PocketBaseField } from "@/lib/pocketbase";

type ParsedRow = Record<string, unknown>;

type ParsedDataset = {
  fileName: string;
  format: "csv" | "json";
  columns: string[];
  rows: ParsedRow[];
};

type MappingState = Record<string, string>;

type ConnectionState = {
  baseUrl: string;
  email: string;
  password: string;
  token: string;
};

type BatchFailure = {
  rowNumber: number;
  message: string;
};

type ImportLog = {
  successCount: number;
  failureCount: number;
  failures: BatchFailure[];
  batchesProcessed: number;
  totalBatches: number;
};

type SchemaResponse = {
  token: string;
  collections: PocketBaseCollection[];
  error?: string;
};

type ImportResponse = {
  successCount: number;
  failureCount: number;
  failures?: BatchFailure[];
  dryRun?: boolean;
  inspected?: number;
  sample?: Array<{ rowNumber: number; record: Record<string, unknown> }>;
  error?: string;
};

type RelationMapping = {
  fieldId: string;
  fieldName: string;
  relatedCollectionId: string;
  relatedCollectionName: string;
  selectedRecordId: string | null;
  selectedRecordLabel: string | null;
};

type RecordOption = {
  id: string;
  displayText: string;
};

const demoRows: ParsedRow[] = [
  { name: "Maple Press", status: "active", seats: 18, tags: "ops|north" },
  { name: "Quarry Lab", status: "paused", seats: 7, tags: "research|pilot" },
  { name: "Bay Studio", status: "active", seats: 31, tags: "sales|vip" },
];

function humanizeType(field: PocketBaseField) {
  const options = field.options ?? {};
  const maxSelect = Number(options.maxSelect ?? 1);

  if (["relation", "select"].includes(field.type) && maxSelect > 1) {
    return `${field.type}[]`;
  }

  return field.type;
}

function toLabel(value: string) {
  return value
    .replace(/[_-]/g, " ")
    .replace(/\b\w/g, (match) => match.toUpperCase());
}

function autoMap(columns: string[], fields: PocketBaseField[]) {
  const fieldNames = new Map(fields.map((field) => [field.name.toLowerCase(), field.name]));

  return columns.reduce<MappingState>((nextMap, column) => {
    const direct = fieldNames.get(column.toLowerCase());
    nextMap[column] = direct ?? "";
    return nextMap;
  }, {});
}

function getRelationTarget(field: PocketBaseField) {
  const options = (field.options ?? {}) as { collectionId?: string; collectionName?: string };
  const rawField = field as PocketBaseField & { collectionId?: string; collectionName?: string };

  return {
    relatedCollectionId: options.collectionId ?? rawField.collectionId ?? "",
    relatedCollectionName: options.collectionName ?? rawField.collectionName ?? "",
  };
}

function parseJsonRows(source: string) {
  const trimmed = source.trim();

  if (!trimmed) {
    throw new Error("The JSON file is empty.");
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown;

    if (Array.isArray(parsed)) {
      return parsed as ParsedRow[];
    }

    throw new Error("Expected a JSON array of objects.");
  } catch {
    const rows = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ParsedRow);

    if (!rows.length) {
      throw new Error("Expected either a JSON array or newline-delimited JSON rows.");
    }

    return rows;
  }
}

function collectColumns(rows: ParsedRow[]) {
  return Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
}

function chunk<T>(items: T[], size: number) {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
}

function renderValue(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return "-";
  }

  if (typeof value === "object") {
    return JSON.stringify(value);
  }

  return String(value);
}

export function ImportStudio() {
  const [connection, setConnection] = useState<ConnectionState>({
    baseUrl: "http://127.0.0.1:8090",
    email: "",
    password: "",
    token: "",
  });
  const [sessionToken, setSessionToken] = useState("");
  const [collections, setCollections] = useState<PocketBaseCollection[]>([]);
  const [selectedCollectionId, setSelectedCollectionId] = useState("");
  const [dataset, setDataset] = useState<ParsedDataset | null>(null);
  const [mapping, setMapping] = useState<MappingState>({});
  const [batchSize, setBatchSize] = useState("100");
  const [dryRun, setDryRun] = useState(true);
  const [connectionState, setConnectionState] = useState<"idle" | "loading" | "ready">("idle");
  const [importState, setImportState] = useState<"idle" | "running" | "done">("idle");
  const [statusMessage, setStatusMessage] = useState(
    "Connect to your PocketBase project, then map a CSV or JSON file into an existing collection.",
  );
  const [log, setLog] = useState<ImportLog>({
    successCount: 0,
    failureCount: 0,
    failures: [],
    batchesProcessed: 0,
    totalBatches: 0,
  });
  const [samplePreview, setSamplePreview] = useState<
    Array<{ rowNumber: number; record: Record<string, unknown> }>
  >([]);
  const [relationMappings, setRelationMappings] = useState<RelationMapping[]>([]);
  const [exportState, setExportState] = useState<"idle" | "loading" | "done">("idle");

  const [pickerModal, setPickerModal] = useState<{
    isOpen: boolean;
    field: RelationMapping | null;
    records: RecordOption[];
    selectedId: string | null;
    search: string;
    loading: boolean;
  }>({
    isOpen: false,
    field: null,
    records: [],
    selectedId: null,
    search: "",
    loading: false,
  });

  const selectedCollection = useMemo(
    () => collections.find((collection) => collection.id === selectedCollectionId),
    [collections, selectedCollectionId],
  );

  const relationFields = useMemo(() => {
    if (!selectedCollection) return [];
    return selectedCollection.fields.filter((f) => f.type === "relation" && !f.system);
  }, [selectedCollection]);

  const regularFields = useMemo(() => {
    if (!selectedCollection) return [];
    return selectedCollection.fields.filter((f) => f.type !== "relation" && !f.system);
  }, [selectedCollection]);

  const mappedRows = useMemo(() => {
    if (!dataset) {
      return [] as Array<{ rowNumber: number; values: Record<string, unknown> }>;
    }

    return dataset.rows.map((row, index) => {
      const values = Object.entries(mapping).reduce<Record<string, unknown>>((record, [column, target]) => {
        if (!target) {
          return record;
        }

        record[target] = row[column];
        return record;
      }, {});

      return {
        rowNumber: index + 2,
        values,
      };
    });
  }, [dataset, mapping]);

  const mappedFieldCount = useMemo(
    () => Object.values(mapping).filter(Boolean).length,
    [mapping],
  );

  const requiredWarnings = useMemo(() => {
    if (!selectedCollection) {
      return [] as string[];
    }

    const selectedFields = new Set(Object.values(mapping).filter(Boolean));

    return selectedCollection.fields
      .filter((field) => field.required && !field.system && !selectedFields.has(field.name))
      .map((field) => `${field.name} is required in PocketBase.`);
  }, [mapping, selectedCollection]);

  const missingRelationSelections = useMemo(() => {
    return relationMappings.filter((r) => !r.selectedRecordId);
  }, [relationMappings]);

  async function connectToPocketBase() {
    try {
      setConnectionState("loading");
      setStatusMessage("Loading collections and schema from PocketBase...");

      const response = await fetch("/api/pocketbase/schema", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          baseUrl: connection.baseUrl,
          token: connection.token.trim() || undefined,
          email: connection.email.trim() || undefined,
          password: connection.password || undefined,
        }),
      });

      const data = (await response.json()) as SchemaResponse;

      if (!response.ok || data.error) {
        setConnectionState("idle");
        setStatusMessage(data.error ?? "Unable to connect to PocketBase.");
        return;
      }

      setCollections(data.collections);
      setSessionToken(data.token);

      // Initialize relation mappings for first collection if none selected
      const collectionId = selectedCollectionId || data.collections[0]?.id || "";
      setSelectedCollectionId(collectionId);

      const nextCollection = data.collections.find((c) => c.id === collectionId);
      if (nextCollection) {
        const rels = nextCollection.fields
          .filter((f) => f.type === "relation" && !f.system)
          .map((f) => {
            const target = getRelationTarget(f);
            return {
              fieldId: f.id ?? f.name,
              fieldName: f.name,
              relatedCollectionId: target.relatedCollectionId,
              relatedCollectionName: target.relatedCollectionName,
              selectedRecordId: null,
              selectedRecordLabel: null,
            };
          });
        setRelationMappings(rels);
      }

      setConnectionState("ready");
      setStatusMessage(`Connected. ${data.collections.length} collections are ready for import.`);
    } catch (error) {
      setConnectionState("idle");
      setStatusMessage(error instanceof Error ? error.message : "Unable to connect to PocketBase.");
    }
  }

  async function handleFileSelection(file: File) {
    const extension = file.name.split(".").pop()?.toLowerCase();
    const format = extension === "json" ? "json" : "csv";
    const text = await file.text();

    let rows: ParsedRow[] = [];

    if (format === "json") {
      rows = parseJsonRows(text);
    } else {
      const parsed = Papa.parse<ParsedRow>(text, {
        header: true,
        skipEmptyLines: true,
        transformHeader: (header) => header.trim(),
      });

      if (parsed.errors.length) {
        throw new Error(parsed.errors[0]?.message || "Unable to parse CSV file.");
      }

      rows = parsed.data.filter((row) => Object.values(row).some((value) => value !== ""));
    }

    const columns = collectColumns(rows);
    setDataset({
      fileName: file.name,
      format,
      columns,
      rows,
    });

    if (selectedCollection) {
      setMapping(autoMap(columns, selectedCollection.fields));
    } else {
      setMapping(columns.reduce<MappingState>((nextMap, column) => ({ ...nextMap, [column]: "" }), {}));
    }

    setLog({
      successCount: 0,
      failureCount: 0,
      failures: [],
      batchesProcessed: 0,
      totalBatches: 0,
    });
    setSamplePreview([]);
    setStatusMessage(
      `Loaded ${rows.length} rows from ${file.name}. Review the field mapping before you import.`,
    );
  }

  function handleCollectionChange(collectionId: string) {
    setSelectedCollectionId(collectionId);
    const nextCollection = collections.find((collection) => collection.id === collectionId);

    if (dataset && nextCollection) {
      setMapping(autoMap(dataset.columns, nextCollection.fields));
    }

    if (nextCollection) {
      const rels = nextCollection.fields
        .filter((f) => f.type === "relation" && !f.system)
        .map((f) => {
          const target = getRelationTarget(f);
          return {
            fieldId: f.id ?? f.name,
            fieldName: f.name,
            relatedCollectionId: target.relatedCollectionId,
            relatedCollectionName: target.relatedCollectionName,
            selectedRecordId: null,
            selectedRecordLabel: null,
          };
        });
      setRelationMappings(rels);
    } else {
      setRelationMappings([]);
    }
  }

  function openRelationPicker(field: RelationMapping) {
    console.debug("[RelationPicker] open", {
      fieldId: field.fieldId,
      fieldName: field.fieldName,
      relatedCollectionId: field.relatedCollectionId,
      relatedCollectionName: field.relatedCollectionName,
      selectedCollectionId,
      selectedCollectionName: selectedCollection?.name,
    });

    setPickerModal({
      isOpen: true,
      field,
      records: [],
      selectedId: field.selectedRecordId,
      search: "",
      loading: true,
    });

    fetchRecordsForPicker(field.relatedCollectionId);
  }

  async function fetchRecordsForPicker(collectionId: string) {
    if (!collectionId) {
      console.warn("[RelationPicker] missing related collection id", {
        collectionId,
        activeField: pickerModal.field?.fieldName,
      });
      setPickerModal((prev) => ({ ...prev, records: [], loading: false }));
      return;
    }

    try {
      const relatedCollection = collections.find(
        (c) => c.id === collectionId || c.name === collectionId,
      );
      const collectionName = relatedCollection?.name ?? collectionId;

      console.debug("[RelationPicker] fetching records", {
        requestedCollectionId: collectionId,
        resolvedCollectionId: relatedCollection?.id,
        resolvedCollectionName: collectionName,
      });

      const recordsResponse = await fetch("/api/pocketbase/records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: connection.baseUrl,
          token: sessionToken,
          collection: collectionName,
        }),
      });

      if (!recordsResponse.ok) {
        console.error("[RelationPicker] records fetch failed", {
          status: recordsResponse.status,
          statusText: recordsResponse.statusText,
          collectionName,
        });
        throw new Error("Failed to fetch records");
      }

      const recordsData = (await recordsResponse.json()) as {
        items?: Record<string, unknown>[];
        error?: string;
      };

      if (recordsData.error) {
        console.error("[RelationPicker] records API error", {
          collectionName,
          error: recordsData.error,
        });
        throw new Error(recordsData.error);
      }

      const records = (recordsData.items ?? []) as Array<{ id: string; [key: string]: unknown }>;

      console.debug("[RelationPicker] records loaded", {
        collectionName,
        itemCount: records.length,
        sampleKeys: records[0] ? Object.keys(records[0]) : [],
      });

      // Get display fields from the collection
      const col = collections.find((c) => c.id === collectionId || c.name === collectionId);
      const textFields = col?.fields.filter((f) => f.type === "text" && f.name !== "id") ?? [];
      const nameFields = textFields.filter(
        (f) => f.name.toLowerCase().includes("name") || f.name.toLowerCase().startsWith("name"),
      );

      let displayFields: string[] = [];
      if (nameFields.length >= 2) {
        displayFields = [nameFields[0].name, nameFields[1].name];
      } else if (nameFields.length === 1) {
        const other = textFields.find((f) => f.name !== nameFields[0].name);
        displayFields = other ? [nameFields[0].name, other.name] : [nameFields[0].name];
      } else {
        displayFields = textFields.slice(0, 2).map((f) => f.name);
      }

      const recordOptions: RecordOption[] = records.map((record) => {
        const displayParts = displayFields
          .map((field) => {
            const val = record[field];
            return val !== undefined && val !== null ? String(val) : null;
          })
          .filter(Boolean);
        const displayText = displayParts.length > 0 ? displayParts.join(" - ") : record.id;
        return { id: record.id, displayText };
      });

      console.debug("[RelationPicker] display resolution", {
        collectionName,
        displayFields,
        optionCount: recordOptions.length,
        firstOption: recordOptions[0] ?? null,
      });

      setPickerModal((prev) => ({ ...prev, records: recordOptions, loading: false }));
    } catch (error) {
      console.error("[RelationPicker] unable to prepare picker records", {
        collectionId,
        error,
      });
      setPickerModal((prev) => ({ ...prev, records: [], loading: false }));
    }
  }

  function closeRelationPicker() {
    setPickerModal({
      isOpen: false,
      field: null,
      records: [],
      selectedId: null,
      search: "",
      loading: false,
    });
  }

  function confirmRelationSelection() {
    if (!pickerModal.field || !pickerModal.selectedId) return;

    const selectedRecord = pickerModal.records.find((r) => r.id === pickerModal.selectedId);

    setRelationMappings((prev) =>
      prev.map((r) =>
        r.fieldId === pickerModal.field!.fieldId
          ? {
              ...r,
              selectedRecordId: pickerModal.selectedId,
              selectedRecordLabel: selectedRecord?.displayText ?? pickerModal.selectedId,
            }
          : r,
      ),
    );
    closeRelationPicker();
  }

  const filteredPickerRecords = useMemo(() => {
    if (!pickerModal.search) return pickerModal.records;
    const q = pickerModal.search.toLowerCase();
    return pickerModal.records.filter((r) => r.displayText.toLowerCase().includes(q));
  }, [pickerModal.records, pickerModal.search]);

  async function handleExport() {
    if (!selectedCollection || !connectionState) {
      return;
    }

    setExportState("loading");
    setStatusMessage(`Exporting ${selectedCollection.name} records to CSV...`);

    try {
      const response = await fetch("/api/pocketbase/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: connection.baseUrl,
          token: sessionToken,
          collection: selectedCollection.id,
        }),
      });

      const data = (await response.json()) as {
        fields?: string[];
        records?: Record<string, unknown>[];
        truncated?: boolean;
        error?: string;
      };

      if (!response.ok || data.error) {
        throw new Error(data.error ?? "Export failed.");
      }

      const fields = data.fields ?? [];
      const records = data.records ?? [];

      const csv = Papa.unparse({
        fields,
        data: records.map((r) => {
          const row: Record<string, unknown> = {};
          for (const field of fields) {
            const value = r[field];
            row[field] = value !== undefined && value !== null ? value : "";
          }
          return row;
        }),
      });

      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${selectedCollection.name}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setExportState("done");
      setStatusMessage(
        `Exported ${records.length} records from ${selectedCollection.name}.` +
          (data.truncated ? " (limited to 1,000 records)" : ""),
      );
    } catch (error) {
      setExportState("idle");
      setStatusMessage(error instanceof Error ? error.message : "Export request failed.");
    }
  }

  async function runImport() {
    if (!selectedCollection || !dataset) {
      setStatusMessage("Choose a collection and load a file before importing.");
      return;
    }

    const cleanRows = mappedRows.filter((row) => Object.keys(row.values).length > 0);

    if (!cleanRows.length) {
      setStatusMessage("Map at least one source column to a PocketBase field.");
      return;
    }

    const incompleteRelations = relationMappings.filter((r) => !r.selectedRecordId);
    if (incompleteRelations.length > 0) {
      setStatusMessage(
        `Select a record for each relation field: ${incompleteRelations.map((r) => r.fieldName).join(", ")}`,
      );
      return;
    }

    const batchCount = Math.max(1, Number(batchSize) || 100);
    const batches = chunk(cleanRows, batchCount);

    setImportState("running");
    setSamplePreview([]);
    setLog({
      successCount: 0,
      failureCount: 0,
      failures: [],
      batchesProcessed: 0,
      totalBatches: batches.length,
    });
    setStatusMessage(
      dryRun ? "Running dry preview against the mapped data..." : "Importing records into PocketBase...",
    );

    let successCount = 0;
    let failureCount = 0;
    const failures: BatchFailure[] = [];
    const drySamples: Array<{ rowNumber: number; record: Record<string, unknown> }> = [];

    try {
      for (const [index, rows] of batches.entries()) {
        const response = await fetch("/api/pocketbase/import", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            baseUrl: connection.baseUrl,
            token: sessionToken,
            collection: selectedCollection.id,
            dryRun,
            rows,
            relationMappings,
          }),
        });

        const result = (await response.json()) as ImportResponse;

        if (!response.ok || result.error) {
          failures.push({
            rowNumber: rows[0]?.rowNumber ?? 0,
            message: result.error ?? "Batch failed.",
          });
          failureCount += rows.length;
        } else {
          successCount += result.successCount;
          failureCount += result.failureCount;
          failures.push(...(result.failures ?? []));

          if (result.sample?.length) {
            drySamples.push(...result.sample);
          }
        }

        setLog({
          successCount,
          failureCount,
          failures: [...failures],
          batchesProcessed: index + 1,
          totalBatches: batches.length,
        });
      }

      setImportState("done");
      setSamplePreview(drySamples.slice(0, 6));
      setStatusMessage(
        dryRun
          ? `Dry run complete. ${cleanRows.length} rows were prepared for ${selectedCollection.name}.`
          : `Import complete. ${successCount} records were created in ${selectedCollection.name}.`,
      );
    } catch (error) {
      setImportState("done");
      setStatusMessage(error instanceof Error ? error.message : "Import request failed.");
    }
  }

  const previewRows: ParsedRow[] = dataset?.rows.slice(0, 4) ?? demoRows;
  const previewColumns = collectColumns(previewRows);
  const progress = log.totalBatches ? (log.batchesProcessed / log.totalBatches) * 100 : 0;

  return (
    <main className="relative overflow-hidden px-4 py-8 text-foreground sm:px-6 lg:px-10">
      <div className="pointer-events-none absolute inset-0 grid-fade opacity-70" />
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <section className="panel panel-strong relative overflow-hidden rounded-[32px] px-6 py-8 sm:px-8 lg:px-10">
          <div className="absolute -top-16 right-0 h-40 w-40 rounded-full bg-accent/10 blur-3xl" />
          <div className="absolute bottom-0 left-0 h-32 w-32 rounded-full bg-accent-strong/10 blur-3xl" />
          <div className="relative grid gap-8 lg:grid-cols-[1.25fr_0.75fr] lg:items-end">
            <div className="space-y-5">
              <span className="inline-flex items-center rounded-full border border-line bg-white/60 px-3 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-accent-strong">
                PocketBase Import Studio
              </span>
              <div className="max-w-3xl space-y-3">
                <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
                  Upload, map, and import bulk data without leaving your browser.
                </h1>
                <p className="max-w-2xl text-base leading-7 text-muted sm:text-lg">
                  Connect to an existing PocketBase instance, preview collection fields, auto-map
                  CSV or JSON columns, then stream records in safe batches.
                </p>
              </div>
              <div className="flex flex-wrap gap-3 text-sm text-muted">
                <span className="rounded-full bg-white/60 px-3 py-1">CSV + JSON support</span>
                <span className="rounded-full bg-white/60 px-3 py-1">Dry-run preview</span>
                <span className="rounded-full bg-white/60 px-3 py-1">Per-row failure log</span>
              </div>
            </div>

            <div className="panel rounded-[28px] p-5">
              <div className="flex items-center justify-between text-sm text-muted">
                <span>Current status</span>
                <span className="font-mono text-xs uppercase tracking-[0.2em]">{importState}</span>
              </div>
              <p className="mt-4 text-lg font-semibold leading-7">{statusMessage}</p>
              <div className="mt-5 h-2 overflow-hidden rounded-full bg-accent-soft/60">
                <div
                  className="h-full rounded-full bg-accent transition-all duration-300"
                  style={{ width: `${Math.max(progress, importState === "done" ? 100 : 5)}%` }}
                />
              </div>
              <div className="mt-5 grid grid-cols-3 gap-3 text-sm">
                <div className="rounded-2xl bg-white/65 p-3">
                  <div className="font-mono text-xs uppercase tracking-[0.18em] text-muted">
                    Success
                  </div>
                  <div className="mt-2 text-2xl font-semibold text-ok">{log.successCount}</div>
                </div>
                <div className="rounded-2xl bg-white/65 p-3">
                  <div className="font-mono text-xs uppercase tracking-[0.18em] text-muted">
                    Failed
                  </div>
                  <div className="mt-2 text-2xl font-semibold text-danger">{log.failureCount}</div>
                </div>
                <div className="rounded-2xl bg-white/65 p-3">
                  <div className="font-mono text-xs uppercase tracking-[0.18em] text-muted">
                    Batches
                  </div>
                  <div className="mt-2 text-2xl font-semibold text-accent-strong">
                    {log.batchesProcessed}/{log.totalBatches}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="grid gap-6 lg:grid-cols-[0.95fr_1.05fr]">
          <div className="space-y-6">
            <div className="panel rounded-[28px] p-6">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted">Step 1</p>
                  <h2 className="mt-2 text-2xl font-semibold">Connect to PocketBase</h2>
                </div>
                <span className="rounded-full bg-accent-soft px-3 py-1 text-xs font-semibold text-accent-strong">
                  {connectionState === "ready" ? "Connected" : "Local or remote"}
                </span>
              </div>
              <div className="mt-5 grid gap-4">
                <label className="grid gap-2 text-sm">
                  <span className="font-medium">PocketBase URL</span>
                  <div className="field-shell rounded-2xl px-4 py-3">
                    <input
                      className="w-full bg-transparent outline-none"
                      value={connection.baseUrl}
                      onChange={(event) =>
                        setConnection((current) => ({ ...current, baseUrl: event.target.value }))
                      }
                      placeholder="http://127.0.0.1:8090"
                    />
                  </div>
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="grid gap-2 text-sm">
                    <span className="font-medium">Superuser email</span>
                    <div className="field-shell rounded-2xl px-4 py-3">
                      <input
                        className="w-full bg-transparent outline-none"
                        value={connection.email}
                        onChange={(event) =>
                          setConnection((current) => ({ ...current, email: event.target.value }))
                        }
                        placeholder="owner@example.com"
                      />
                    </div>
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span className="font-medium">Password</span>
                    <div className="field-shell rounded-2xl px-4 py-3">
                      <input
                        className="w-full bg-transparent outline-none"
                        type="password"
                        value={connection.password}
                        onChange={(event) =>
                          setConnection((current) => ({
                            ...current,
                            password: event.target.value,
                          }))
                        }
                        placeholder="••••••••"
                      />
                    </div>
                  </label>
                </div>
                <label className="grid gap-2 text-sm">
                  <span className="font-medium">Or paste an existing token</span>
                  <div className="field-shell rounded-2xl px-4 py-3">
                    <input
                      className="w-full bg-transparent outline-none"
                      value={connection.token}
                      onChange={(event) =>
                        setConnection((current) => ({ ...current, token: event.target.value }))
                      }
                      placeholder="PocketBase auth token"
                    />
                  </div>
                </label>
                <button
                  type="button"
                  className="inline-flex w-fit items-center rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white transition hover:-translate-y-0.5 hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={() => void connectToPocketBase()}
                  disabled={connectionState === "loading"}
                >
                  {connectionState === "loading" ? "Loading collections..." : "Load collections"}
                </button>
              </div>

              <div className="mt-6 rounded-[24px] border border-line bg-white/55 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">Target collection</p>
                    <p className="text-sm text-muted">
                      Choose the existing collection that should receive your imported rows.
                    </p>
                  </div>
                  <span className="font-mono text-xs uppercase tracking-[0.18em] text-muted">
                    {collections.length} loaded
                  </span>
                </div>
                <div className="field-shell mt-4 rounded-2xl px-4 py-3">
                  <select
                    className="w-full bg-transparent outline-none"
                    value={selectedCollectionId}
                    onChange={(event) => handleCollectionChange(event.target.value)}
                  >
                    <option value="">Select a collection</option>
                    {collections.map((collection) => (
                      <option key={collection.id} value={collection.id}>
                        {collection.name}
                      </option>
                    ))}
                  </select>
                </div>
                {selectedCollection ? (
                  <>
                    {regularFields.length > 0 && (
                      <div className="mt-4 flex flex-wrap gap-2">
                        {regularFields.slice(0, 12).map((field) => (
                          <span
                            key={field.name}
                            className="rounded-full border border-line bg-background/70 px-3 py-1 text-xs"
                          >
                            {field.name} - {humanizeType(field)}
                          </span>
                        ))}
                      </div>
                    )}
                    {relationFields.length > 0 && (
                      <div className="mt-4">
                        <p className="text-xs font-medium uppercase tracking-wider text-muted">
                          Relation Fields
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {relationFields.map((field) => {
                            const mapping = relationMappings.find(
                              (r) => r.fieldId === (field.id ?? field.name),
                            );
                            const isSelected = mapping?.selectedRecordId;
                            return (
                              <span
                                key={field.name}
                                className={`rounded-full border px-3 py-1 text-xs ${
                                  isSelected
                                    ? "border-ok bg-emerald-50/70 text-ok"
                                    : "border-line bg-background/70 text-muted"
                                }`}
                              >
                                {field.name} - {humanizeType(field)}{" "}
                                {isSelected ? "✓" : ""}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-4">
                      <div>
                        <p className="text-xs font-medium uppercase tracking-wider text-muted">
                          Export
                        </p>
                        <p className="mt-0.5 text-sm text-muted">
                          Download all records as a CSV file (up to 1,000).
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleExport()}
                        disabled={exportState === "loading"}
                        className="inline-flex items-center rounded-full border border-accent bg-white px-4 py-2 text-sm font-medium text-accent-strong transition hover:bg-accent-soft/40 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {exportState === "loading" ? "Exporting..." : "Export CSV"}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            </div>

            <div className="panel rounded-[28px] p-6">
              <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted">Step 2</p>
              <h2 className="mt-2 text-2xl font-semibold">Load a dataset</h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                Use a CSV with headers or a JSON array. Newline-delimited JSON also works.
              </p>
              <label className="mt-5 flex cursor-pointer flex-col items-center justify-center rounded-[24px] border border-dashed border-line bg-white/45 px-5 py-10 text-center transition hover:border-accent hover:bg-white/70">
                <span className="text-sm font-semibold uppercase tracking-[0.16em] text-accent-strong">
                  Drop a CSV or JSON file here
                </span>
                <span className="mt-2 max-w-xs text-sm leading-6 text-muted">
                  The file is parsed in the browser first so you can preview and remap before
                  anything is sent to PocketBase.
                </span>
                <input
                  className="hidden"
                  type="file"
                  accept=".csv,.json,application/json,text/csv"
                  onChange={(event) => {
                    const file = event.target.files?.[0];

                    if (!file) {
                      return;
                    }

                    void handleFileSelection(file).catch((error: unknown) => {
                      setStatusMessage(
                        error instanceof Error ? error.message : "Unable to parse the uploaded file.",
                      );
                    });
                  }}
                />
              </label>

              <div className="mt-5 rounded-[24px] border border-line bg-white/55 p-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-medium">{dataset?.fileName ?? "Sample preview"}</p>
                    <p className="text-sm text-muted">
                      {dataset
                        ? `${dataset.rows.length} rows • ${dataset.columns.length} columns • ${dataset.format.toUpperCase()}`
                        : "No file yet. These sample rows show the preview layout."}
                    </p>
                  </div>
                  <span className="rounded-full bg-accent-soft px-3 py-1 font-mono text-xs uppercase tracking-[0.18em] text-accent-strong">
                    {dataset?.format ?? "demo"}
                  </span>
                </div>
                <div className="mt-4 overflow-hidden rounded-[20px] border border-line">
                  <div className="overflow-x-auto bg-white/80">
                    <table className="min-w-full text-left text-sm">
                      <thead className="bg-accent-strong text-white">
                        <tr>
                          {previewColumns.map((column) => (
                            <th key={column} className="px-4 py-3 font-medium">
                              {column}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {previewRows.slice(0, 3).map((row, index) => (
                          <tr
                            key={`${index}-${Object.keys(row)[0] ?? "row"}`}
                            className="border-t border-line"
                          >
                            {previewColumns.map((column) => (
                              <td key={`${index}-${column}`} className="px-4 py-3 text-muted">
                                {renderValue(row[column])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-6">
            <div className="panel rounded-[28px] p-6">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted">Step 3</p>
                  <h2 className="mt-2 text-2xl font-semibold">Map fields</h2>
                </div>
                <span className="rounded-full bg-white/65 px-3 py-1 text-sm text-muted">
                  {mappedFieldCount} mapped
                </span>
              </div>
              <p className="mt-2 text-sm leading-6 text-muted">
                Matching names auto-connect. You can leave a source column unmapped to skip it.
              </p>

              {relationFields.length > 0 && (
                <div className="mt-5 rounded-[22px] border border-accent/30 bg-accent-soft/30 p-4">
                  <p className="text-xs font-medium uppercase tracking-wider text-accent-strong">
                    Relation Fields
                  </p>
                  <p className="mt-1 text-sm text-muted">
                    Select a record for each relation field. This value will be applied to all
                    imported rows.
                  </p>
                  <div className="mt-4 space-y-3">
                    {relationFields.map((field) => {
                      const mapping = relationMappings.find(
                        (r) => r.fieldId === (field.id ?? field.name),
                      );
                      const selectedRecord = mapping?.selectedRecordId;
                      return (
                        <div
                          key={field.name}
                          className="flex items-center justify-between rounded-xl border border-line bg-white/60 px-4 py-3"
                        >
                          <div className="flex items-center gap-3">
                            <span className="rounded-full bg-accent-soft/60 px-2 py-0.5 text-xs font-medium text-accent-strong">
                              {humanizeType(field)}
                            </span>
                            <span className="font-medium">{field.name}</span>
                            {selectedRecord && (
                              <span className="rounded-full bg-ok/20 px-2 py-0.5 text-xs text-ok">
                                Selected: {mapping?.selectedRecordLabel ?? selectedRecord}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const relMapping = relationMappings.find(
                                (r) => r.fieldId === (field.id ?? field.name),
                              );
                              if (relMapping) openRelationPicker(relMapping);
                            }}
                            className="rounded-full border border-accent bg-white px-4 py-1.5 text-xs font-medium text-accent-strong transition hover:bg-accent-soft/40"
                          >
                            {selectedRecord ? "Change" : "Select"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  {missingRelationSelections.length > 0 && (
                    <div className="mt-3 rounded-xl border border-danger/30 bg-rose-50/70 px-4 py-3 text-sm text-danger">
                      Select a record for:{" "}
                      {missingRelationSelections.map((r) => r.fieldName).join(", ")}
                    </div>
                  )}
                </div>
              )}

              <div className="mt-5 grid gap-3">
                {(dataset?.columns ?? ["name", "status", "seats", "tags"]).map((column) => (
                  <div
                    key={column}
                    className="grid gap-3 rounded-[22px] border border-line bg-white/55 p-4 sm:grid-cols-[0.95fr_1.05fr]"
                  >
                    <div>
                      <div className="font-medium">{toLabel(column)}</div>
                      <div className="mt-1 font-mono text-xs uppercase tracking-[0.16em] text-muted">
                        Source: {column}
                      </div>
                    </div>
                    <div className="field-shell rounded-2xl px-4 py-3">
                      <select
                        className="w-full bg-transparent outline-none"
                        value={mapping[column] ?? ""}
                        onChange={(event) =>
                          setMapping((current) => ({ ...current, [column]: event.target.value }))
                        }
                      >
                        <option value="">Skip this column</option>
                        {regularFields.map((field) => (
                          <option key={field.name} value={field.name}>
                            {field.name} - {humanizeType(field)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
              {requiredWarnings.length ? (
                <div className="mt-5 rounded-[22px] border border-warn/30 bg-amber-50/70 p-4 text-sm text-warn">
                  {requiredWarnings.join(" ")}
                </div>
              ) : (
                <div className="mt-5 rounded-[22px] border border-ok/20 bg-emerald-50/70 p-4 text-sm text-ok">
                  Required fields are covered by the current mapping.
                </div>
              )}
            </div>

            <div className="panel rounded-[28px] p-6">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted">Step 4</p>
                  <h2 className="mt-2 text-2xl font-semibold">Preview and import</h2>
                </div>
                <span className="rounded-full bg-accent-soft px-3 py-1 text-xs font-semibold uppercase tracking-[0.16em] text-accent-strong">
                  Safe batches
                </span>
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-[1fr_auto]">
                <label className="grid gap-2 text-sm">
                  <span className="font-medium">Batch size</span>
                  <div className="field-shell rounded-2xl px-4 py-3">
                    <input
                      className="w-full bg-transparent outline-none"
                      value={batchSize}
                      onChange={(event) =>
                        setBatchSize(event.target.value.replace(/[^\d]/g, ""))
                      }
                    />
                  </div>
                </label>
                <label className="flex items-end gap-3 rounded-[22px] border border-line bg-white/50 px-4 py-3 text-sm">
                  <input
                    type="checkbox"
                    checked={dryRun}
                    onChange={(event) => setDryRun(event.target.checked)}
                  />
                  <span>
                    Run a dry preview first
                    <span className="mt-1 block text-muted">
                      Recommended when you are validating a new mapping.
                    </span>
                  </span>
                </label>
              </div>

              <div className="mt-5 flex flex-wrap gap-3">
                <button
                  type="button"
                  className="inline-flex items-center rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white transition hover:-translate-y-0.5 hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={() => void runImport()}
                  disabled={importState === "running" || !selectedCollection || !dataset}
                >
                  {dryRun ? "Run dry preview" : "Start import"}
                </button>
                <button
                  type="button"
                  className="inline-flex items-center rounded-full border border-line px-5 py-3 text-sm font-semibold transition hover:-translate-y-0.5 hover:bg-white/70"
                  onClick={() => {
                    if (!dataset || !selectedCollection) {
                      return;
                    }

                    setMapping(autoMap(dataset.columns, selectedCollection.fields));
                  }}
                  disabled={!dataset || !selectedCollection}
                >
                  Reset auto-mapping
                </button>
              </div>

              <div className="mt-6 grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
                <div className="rounded-[24px] border border-line bg-white/55 p-4">
                  <p className="font-medium">Mapped payload preview</p>
                  <p className="mt-1 text-sm text-muted">
                    The first rows after source columns are converted into PocketBase field names.
                  </p>
                  <div className="mt-4 space-y-3 font-mono text-xs">
                    {mappedRows.slice(0, 3).map((row) => (
                      <pre
                        key={row.rowNumber}
                        className="overflow-x-auto rounded-2xl bg-accent-strong px-4 py-3 text-white"
                      >
                        {JSON.stringify(row.values, null, 2)}
                      </pre>
                    ))}
                    {!mappedRows.length ? (
                      <div className="rounded-2xl border border-dashed border-line px-4 py-5 text-muted">
                        Upload a file and map its columns to see a ready-to-send payload.
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="rounded-[24px] border border-line bg-white/55 p-4">
                  <p className="font-medium">Import feedback</p>
                  <p className="mt-1 text-sm text-muted">
                    Dry runs return normalized examples. Real imports keep a row-level failure list
                    for quick retries.
                  </p>
                  <div className="mt-4 space-y-3">
                    {samplePreview.length ? (
                      <div className="space-y-3 font-mono text-xs">
                        {samplePreview.map((item) => (
                          <pre
                            key={`${item.rowNumber}-${Object.keys(item.record)[0] ?? "sample"}`}
                            className="overflow-x-auto rounded-2xl bg-background px-4 py-3"
                          >
                            row {item.rowNumber}: {JSON.stringify(item.record, null, 2)}
                          </pre>
                        ))}
                      </div>
                    ) : null}
                    {log.failures.length ? (
                      <div className="max-h-80 space-y-2 overflow-y-auto pr-1 text-sm">
                        {log.failures.map((failure, index) => (
                          <div
                            key={`${failure.rowNumber}-${index}`}
                            className="rounded-2xl border border-danger/20 bg-rose-50/70 px-4 py-3 text-danger"
                          >
                            Row {failure.rowNumber}: {failure.message}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-dashed border-line px-4 py-5 text-sm text-muted">
                        No failures logged yet.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Relation Record Picker Modal */}
      {pickerModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="panel w-full max-w-lg max-h-[80vh] overflow-hidden rounded-[28px] p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-semibold">
                Select {pickerModal.field?.fieldName}
              </h3>
              <button
                type="button"
                onClick={closeRelationPicker}
                className="rounded-full p-2 hover:bg-accent-soft/40"
              >
                ✕
              </button>
            </div>
            <p className="mt-2 text-sm text-muted">
              Select one record to link to all imported rows.
            </p>
            <p className="mt-1 font-mono text-xs text-muted">
              Debug: relId={pickerModal.field?.relatedCollectionId || "(empty)"} relName=
              {pickerModal.field?.relatedCollectionName || "(empty)"} records=
              {pickerModal.records.length}
            </p>
            <div className="mt-4">
              <div className="field-shell rounded-2xl px-4 py-3">
                <input
                  className="w-full bg-transparent outline-none"
                  placeholder="Search records..."
                  value={pickerModal.search}
                  onChange={(event) =>
                    setPickerModal((prev) => ({ ...prev, search: event.target.value }))
                  }
                />
              </div>
            </div>
            <div className="mt-4 max-h-80 overflow-y-auto rounded-xl border border-line">
              {pickerModal.loading ? (
                <div className="flex items-center justify-center py-8 text-muted">
                  Loading records...
                </div>
              ) : filteredPickerRecords.length === 0 ? (
                <div className="flex items-center justify-center py-8 text-muted">
                  {pickerModal.search ? "No matching records found." : "No records available."}
                </div>
              ) : (
                filteredPickerRecords.map((record) => (
                  <label
                    key={record.id}
                    className={`flex cursor-pointer items-center gap-3 border-b border-line px-4 py-3 last:border-0 ${
                      pickerModal.selectedId === record.id
                        ? "bg-accent-soft/40"
                        : "hover:bg-accent-soft/20"
                    }`}
                  >
                    <input
                      type="radio"
                      name="recordSelection"
                      checked={pickerModal.selectedId === record.id}
                      onChange={() =>
                        setPickerModal((prev) => ({ ...prev, selectedId: record.id }))
                      }
                      className="accent-accent"
                    />
                    <span className="font-medium">{record.displayText}</span>
                    <span className="ml-auto font-mono text-xs text-muted">
                      {record.id.slice(0, 8)}...
                    </span>
                  </label>
                ))
              )}
            </div>
            <div className="mt-4 flex justify-end gap-3">
              <button
                type="button"
                onClick={closeRelationPicker}
                className="rounded-full border border-line px-5 py-2.5 text-sm font-medium transition hover:bg-white/60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmRelationSelection}
                disabled={!pickerModal.selectedId}
                className="rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                Confirm Selection
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
