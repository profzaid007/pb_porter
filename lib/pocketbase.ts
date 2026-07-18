export type AuthPayload = {
  baseUrl: string;
  token?: string;
  email?: string;
  password?: string;
};

export type PocketBaseField = {
  id?: string;
  name: string;
  type: string;
  required?: boolean;
  system?: boolean;
  presentable?: boolean;
  options?: Record<string, unknown>;
};

export type PocketBaseCollection = {
  id: string;
  name: string;
  type?: string;
  system?: boolean;
  fields: PocketBaseField[];
};

type AuthSuccess = {
  token?: string;
  admin?: unknown;
  record?: unknown;
};

function sanitizeBaseUrl(baseUrl: string) {
  return baseUrl.trim().replace(/\/$/, "");
}

async function parseError(response: Response) {
  const text = await response.text();

  try {
    const data = JSON.parse(text) as {
      message?: string;
      data?: Record<string, { message?: string }>;
    };

    const fieldMessages = data.data
      ? Object.entries(data.data)
          .map(([key, value]) => `${key}: ${value.message ?? "Invalid value"}`)
          .join(", ")
      : "";

    return [data.message, fieldMessages].filter(Boolean).join(" | ") || response.statusText;
  } catch {
    return text || response.statusText;
  }
}

async function authenticate(baseUrl: string, payload: AuthPayload) {
  if (payload.token) {
    return payload.token;
  }

  if (!payload.email || !payload.password) {
    throw new Error("Provide either a PocketBase token or a superuser email and password.");
  }

  const endpoints = [
    "/api/collections/_superusers/auth-with-password",
    "/api/admins/auth-with-password",
  ];

  for (const endpoint of endpoints) {
    const response = await fetch(`${baseUrl}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        identity: payload.email,
        email: payload.email,
        password: payload.password,
      }),
      cache: "no-store",
    });

    if (response.ok) {
      const data = (await response.json()) as AuthSuccess;

      if (data.token) {
        return data.token;
      }
    }
  }

  throw new Error("PocketBase authentication failed. Check the server URL and superuser credentials.");
}

function toFieldArray(rawSchema: unknown) {
  if (!Array.isArray(rawSchema)) {
    return [] as PocketBaseField[];
  }

  return rawSchema
    .map((field) => field as Record<string, unknown>)
    .filter((field) => typeof field.name === "string" && typeof field.type === "string")
    .map((field) => {
      const fieldOptions =
        field.options && typeof field.options === "object"
          ? { ...(field.options as Record<string, unknown>) }
          : {};

      if (field.type === "relation") {
        const relationCollectionId = field.collectionId;
        const relationCollectionName = field.collectionName;
        const relationMaxSelect = field.maxSelect;
        const relationMinSelect = field.minSelect;
        const relationCascadeDelete = field.cascadeDelete;

        if (typeof relationCollectionId === "string" && !fieldOptions.collectionId) {
          fieldOptions.collectionId = relationCollectionId;
        }
        if (typeof relationCollectionName === "string" && !fieldOptions.collectionName) {
          fieldOptions.collectionName = relationCollectionName;
        }
        if (typeof relationMaxSelect === "number" && fieldOptions.maxSelect === undefined) {
          fieldOptions.maxSelect = relationMaxSelect;
        }
        if (typeof relationMinSelect === "number" && fieldOptions.minSelect === undefined) {
          fieldOptions.minSelect = relationMinSelect;
        }
        if (
          typeof relationCascadeDelete === "boolean" &&
          fieldOptions.cascadeDelete === undefined
        ) {
          fieldOptions.cascadeDelete = relationCascadeDelete;
        }
      }

      return {
        id: typeof field.id === "string" ? field.id : undefined,
        name: field.name as string,
        type: field.type as string,
        required: Boolean(field.required),
        system: Boolean(field.system),
        presentable: Boolean(field.presentable),
        options: Object.keys(fieldOptions).length ? fieldOptions : undefined,
      };
    });
}

function normalizeCollection(rawCollection: Record<string, unknown>) {
  const schema = rawCollection.schema ?? rawCollection.fields;

  return {
    id: String(rawCollection.id ?? rawCollection.name ?? ""),
    name: String(rawCollection.name ?? rawCollection.id ?? ""),
    type: typeof rawCollection.type === "string" ? rawCollection.type : undefined,
    system: Boolean(rawCollection.system),
    fields: toFieldArray(schema),
  } satisfies PocketBaseCollection;
}

export async function getCollections(payload: AuthPayload) {
  const baseUrl = sanitizeBaseUrl(payload.baseUrl);
  const token = await authenticate(baseUrl, payload);

  const response = await fetch(`${baseUrl}/api/collections?perPage=200`, {
    headers: {
      Authorization: token,
    },
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(await parseError(response));
  }

  const data = (await response.json()) as { items?: unknown[] } | unknown[];
  const items = Array.isArray(data) ? data : Array.isArray(data.items) ? data.items : [];
  const collections = items
    .map((item) => normalizeCollection(item as Record<string, unknown>))
    .filter((collection) => collection.name && collection.type !== "view")
    .sort((left, right) => left.name.localeCompare(right.name));

  return {
    token,
    collections,
  };
}

export async function createRecord(
  payload: Pick<AuthPayload, "baseUrl" | "token">,
  collection: string,
  record: Record<string, unknown>,
) {
  const response = await fetch(
    `${sanitizeBaseUrl(payload.baseUrl)}/api/collections/${encodeURIComponent(collection)}/records`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: payload.token ?? "",
      },
      body: JSON.stringify(record),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    throw new Error(await parseError(response));
  }

  return (await response.json()) as Record<string, unknown>;
}

export async function getRecords(
  payload: Pick<AuthPayload, "baseUrl" | "token">,
  collection: string,
) {
  const baseUrl = sanitizeBaseUrl(payload.baseUrl);

  const response = await fetch(`${baseUrl}/api/collections/${encodeURIComponent(collection)}/records?perPage=500`, {
    headers: {
      Authorization: payload.token ?? "",
    },
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(await parseError(response));
  }

  const data = (await response.json()) as { items?: Record<string, unknown>[] } | Record<string, unknown>[];
  const items = Array.isArray(data) ? data : Array.isArray(data.items) ? data.items : [];

  return items as Array<{ id: string; [key: string]: unknown }>;
}

export async function exportCollection(
  payload: Pick<AuthPayload, "baseUrl" | "token">,
  collectionName: string,
  maxRecords = 1000,
) {
  const baseUrl = sanitizeBaseUrl(payload.baseUrl);
  const allItems: Array<Record<string, unknown>> = [];
  let page = 1;
  const perPage = 500;
  let totalPages = 1;

  while (page <= totalPages && allItems.length < maxRecords) {
    const response = await fetch(
      `${baseUrl}/api/collections/${encodeURIComponent(collectionName)}/records?page=${page}&perPage=${perPage}`,
      {
        headers: {
          Authorization: payload.token ?? "",
        },
        cache: "no-store",
      },
    );

    if (!response.ok) {
      throw new Error(await parseError(response));
    }

    const data = (await response.json()) as {
      items?: Record<string, unknown>[];
      totalPages?: number;
      page?: number;
    };

    const items = Array.isArray(data.items) ? data.items : [];
    allItems.push(...items);

    totalPages = data.totalPages ?? 1;
    page++;
  }

  const truncated = allItems.length >= maxRecords;

  return {
    records: allItems.slice(0, maxRecords),
    totalCount: allItems.length,
    truncated,
  };
}
