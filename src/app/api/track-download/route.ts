import { NextRequest, NextResponse } from "next/server";
import { Redis } from "@upstash/redis";

interface DownloadRecord {
  id: string;
  timestamp: string;
  userAgent: string;
  country?: string;
}

interface AnalyticsData {
  totalDownloads: number;
  recentDownloads: DownloadRecord[];
  dailyStats: Record<string, number>;
}

// Initialize Redis client (will use env vars)
const getRedis = () => {
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    return new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
  }
  return null;
};

// In-memory fallback for development/demo
let memoryStore: AnalyticsData = {
  totalDownloads: 0,
  recentDownloads: [],
  dailyStats: {},
};

export async function POST(request: NextRequest) {
  try {
    const userAgent = request.headers.get("user-agent") || "Unknown";
    const country = request.headers.get("x-country") || request.headers.get("cf-ipcountry") || "Unknown";

    const redis = getRedis();

    // Create new download record
    const now = new Date();
    const dateKey = now.toISOString().split("T")[0]; // YYYY-MM-DD
    const newDownload: DownloadRecord = {
      id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      timestamp: now.toISOString(),
      userAgent: userAgent.substring(0, 200),
      country,
    };

    if (redis) {
      // Use Redis for persistent storage
      await redis.incr("xeno:totalDownloads");
      await redis.lpush("xeno:recentDownloads", JSON.stringify(newDownload));
      await redis.ltrim("xeno:recentDownloads", 0, 99); // Keep last 100
      await redis.hincrby("xeno:dailyStats", dateKey, 1);

      const totalDownloads = await redis.get("xeno:totalDownloads") as number;

      return NextResponse.json({
        success: true,
        totalDownloads
      });
    } else {
      // Use in-memory store as fallback
      memoryStore.totalDownloads += 1;
      memoryStore.recentDownloads.unshift(newDownload);
      memoryStore.recentDownloads = memoryStore.recentDownloads.slice(0, 100);
      memoryStore.dailyStats[dateKey] = (memoryStore.dailyStats[dateKey] || 0) + 1;

      return NextResponse.json({
        success: true,
        totalDownloads: memoryStore.totalDownloads,
        note: "Using in-memory storage (data resets on deploy)"
      });
    }
  } catch (error) {
    console.error("Error tracking download:", error);
    return NextResponse.json({ success: true, error: "Tracking failed" });
  }
}

export async function GET() {
  try {
    const redis = getRedis();

    if (redis) {
      // Fetch from Redis
      const totalDownloads = await redis.get("xeno:totalDownloads") as number || 0;
      const recentDownloadsRaw = await redis.lrange("xeno:recentDownloads", 0, 99);
      const dailyStats = await redis.hgetall("xeno:dailyStats") as Record<string, number> || {};

      const recentDownloads = recentDownloadsRaw.map((item) => {
        if (typeof item === "string") {
          return JSON.parse(item) as DownloadRecord;
        }
        return item as DownloadRecord;
      });

      return NextResponse.json({
        totalDownloads,
        recentDownloads,
        dailyStats,
      });
    } else {
      // Return in-memory store
      return NextResponse.json({
        ...memoryStore,
        note: "Using in-memory storage. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN for persistent storage."
      });
    }
  } catch (error) {
    console.error("Error fetching analytics:", error);
    return NextResponse.json({
      totalDownloads: memoryStore.totalDownloads,
      recentDownloads: memoryStore.recentDownloads,
      dailyStats: memoryStore.dailyStats,
      error: "Failed to fetch from database, showing cached data",
    });
  }
}
