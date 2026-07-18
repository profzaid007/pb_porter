import { NextResponse } from "next/server";

import { createRecord, getCollections, type PocketBaseField } from "@/lib/pocketbase";

type ImportRow = {
  rowNumber: number;
  values: Record<string, unknown>;
};

type RelationMapping = {
  fieldId: string;
  fieldName: string;
  relatedCollectionId: string;
  relatedCollectionName: string;
  selectedRecordId: string;
};

function isTruthy(input: string) {
  return ["true", "1", "yes", "y", "on"].includes(input.toLowerCase());
}

function isFalsy(input: string) {
  return ["false", "0", "no", "n", "off"].includes(input.toLowerCase());
}

function splitMultiValue(input: string) {
  return input
    .split(/\s*\|\s*|\s*,\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function coerceValue(value: unknown, field: PocketBaseField) {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value !== "string") {
    return value;
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return field.type === "bool" ? false : null;
  }

  switch (field.type) {
    case "number": {
      const nextNumber = Number(trimmed);
      return Number.isFinite(nextNumber) ? nextNumber : value;
    }
    case "bool":
      if (isTruthy(trimmed)) {
        return true;
      }

      if (isFalsy(trimmed)) {
        return false;
      }

      return value;
    case "json":
      try {
        return JSON.parse(trimmed);
      } catch {
        return value;
      }
    case "relation":
    case "select": {
      const maxSelect = Number(field.options?.maxSelect ?? 1);
      return maxSelect > 1 ? splitMultiValue(trimmed) : trimmed;
    }
    default:
      return trimmed;
  }
}

function normalizeRecord(values: Record<string, unknown>, fields: PocketBaseField[]) {
  const fieldMap = new Map(fields.map((field) => [field.name, field]));

  return Object.entries(values).reduce<Record<string, unknown>>((record, [key, value]) => {
    const field = fieldMap.get(key);

    if (!field || field.system) {
      return record;
    }

    record[key] = coerceValue(value, field);
    return record;
  }, {});
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      baseUrl?: string;
      token?: string;
      collection?: string;
      dryRun?: boolean;
      rows?: ImportRow[];
      relationMappings?: RelationMapping[];
    };

    if (!body.baseUrl || !body.token || !body.collection) {
      return NextResponse.json(
        { error: "PocketBase URL, token, and collection are required." },
        { status: 400 },
      );
    }

    const missingRelations = (body.relationMappings ?? []).filter((r) => !r.selectedRecordId);
    if (missingRelations.length) {
      return NextResponse.json(
        {
          error: `Relation fields require a record selection: ${missingRelations.map((r) => r.fieldName).join(", ")}.`,
        },
        { status: 400 },
      );
    }

    const rows = Array.isArray(body.rows) ? body.rows : [];
    const { collections } = await getCollections({
      baseUrl: body.baseUrl,
      token: body.token,
    });

    const selectedCollection = collections.find(
      (collection) => collection.id === body.collection || collection.name === body.collection,
    );

    if (!selectedCollection) {
      return NextResponse.json({ error: "Collection was not found." }, { status: 404 });
    }

    const normalizedRows = rows.map((row) => ({
      rowNumber: row.rowNumber,
      record: normalizeRecord(row.values, selectedCollection.fields),
    }));

    if (body.dryRun) {
      return NextResponse.json({
        successCount: 0,
        failureCount: 0,
        dryRun: true,
        inspected: normalizedRows.length,
        sample: normalizedRows.slice(0, 5),
      });
    }

    const failures: Array<{ rowNumber: number; message: string }> = [];
    let successCount = 0;

    for (const row of normalizedRows) {
      try {
        const presetRelations = (body.relationMappings ?? []).reduce<Record<string, unknown>>(
          (acc, mapping) => {
            if (mapping.selectedRecordId) {
              acc[mapping.fieldName] = mapping.selectedRecordId;
            }
            return acc;
          },
          {},
        );

        await createRecord(
          {
            baseUrl: body.baseUrl,
            token: body.token,
          },
          selectedCollection.name,
          { ...presetRelations, ...row.record },
        );
        successCount += 1;
      } catch (error) {
        failures.push({
          rowNumber: row.rowNumber,
          message: error instanceof Error ? error.message : "Unknown import error.",
        });
      }
    }

    return NextResponse.json({
      successCount,
      failureCount: failures.length,
      failures,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Import failed.",
      },
      { status: 500 },
    );
  }
}
