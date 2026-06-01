import { NextResponse } from "next/server";

import { getCollections } from "@/lib/pocketbase";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      baseUrl?: string;
      token?: string;
      email?: string;
      password?: string;
    };

    if (!body.baseUrl) {
      return NextResponse.json({ error: "PocketBase URL is required." }, { status: 400 });
    }

    const result = await getCollections({
      baseUrl: body.baseUrl,
      token: body.token,
      email: body.email,
      password: body.password,
    });

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Unable to load PocketBase schema.",
      },
      { status: 500 },
    );
  }
}
