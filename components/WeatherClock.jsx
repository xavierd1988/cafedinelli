"use client";

import { useEffect, useState } from "react";
import { useDraggable } from "./useDraggable.js";
import { getModulePosition } from "../lib/modulePositions.js";
import { useSceneScale } from "./useSceneScale.js";
import { forecastDay, formatWeatherClock } from "../lib/weatherClockTime.js";

// WMO weather codes → pixel emoji + text colour
const WMO = {
  0:  { icon: "☀", color: "#ffd23f" },
  1:  { icon: "🌤", color: "#ffd23f" },
  2:  { icon: "⛅", color: "#dadfe1" },
  3:  { icon: "☁",  color: "#a0a8b0" },
  45: { icon: "🌫", color: "#a0a8b0" },
  48: { icon: "🌫", color: "#a0a8b0" },
  51: { icon: "🌦", color: "#7cb7ff" },
  53: { icon: "🌦", color: "#7cb7ff" },
  55: { icon: "🌦", color: "#7cb7ff" },
  61: { icon: "🌧", color: "#7cb7ff" },
  63: { icon: "🌧", color: "#7cb7ff" },
  65: { icon: "🌧", color: "#5a9eff" },
  71: { icon: "❄",  color: "#cfe7ff" },
  73: { icon: "❄",  color: "#cfe7ff" },
  75: { icon: "❄",  color: "#cfe7ff" },
  77: { icon: "❄",  color: "#cfe7ff" },
  80: { icon: "🌧", color: "#7cb7ff" },
  81: { icon: "🌧", color: "#7cb7ff" },
  82: { icon: "⛈", color: "#5a9eff" },
  95: { icon: "⛈", color: "#ff6b6b" },
  96: { icon: "⛈", color: "#ff6b6b" },
  99: { icon: "⛈", color: "#ff6b6b" }
};

function lookupWmo(code) {
  return WMO[code] || WMO[0];
}

export default function WeatherClock() {
  const [time, setTime] = useState(null);
  const [weather, setWeather] = useState(null);
  const [error, setError] = useState(null);
  const init = getModulePosition("WeatherClock");
  const sceneScale = useSceneScale();
  const { offset, dragging, handleDragStart } = useDraggable({
    scaled: false,
    name: "WeatherClock",
    initialOffset: init.offset
  });

  // tick clock every 20s (avoid every-second re-render thrash)
  useEffect(() => {
    const tick = () => setTime(new Date());
    tick();
    const id = setInterval(tick, 20 * 1000);
    return () => clearInterval(id);
  }, []);

  // New York is the shared public city for both responsive views. Never ask
  // for device location, even when the desktop clock is hidden on mobile.
  useEffect(() => {
    let cancelled = false;
    const abort = new AbortController();

    async function fetchWeather() {
      try {
        const url = "https://api.open-meteo.com/v1/forecast?latitude=40.71&longitude=-74.0&current_weather=true&daily=temperature_2m_max,temperature_2m_min,weathercode&timezone=America%2FNew_York&forecast_days=5&temperature_unit=fahrenheit";
        const res = await fetch(url, { signal: abort.signal });
        if (!res.ok) throw new Error("Weather unavailable");
        const data = await res.json();
        if (cancelled) return;
        setWeather({
          temp: Math.round(data.current_weather.temperature),
          code: data.current_weather.weathercode,
          highs: data.daily.temperature_2m_max.map(Math.round),
          lows: data.daily.temperature_2m_min.map(Math.round),
          codes: data.daily.weathercode,
          dates: data.daily.time,
          city: "New York",
          timeZone: "America/New_York"
        });
        setError(null);
      } catch (err) {
        if (!cancelled) setError("offline");
      }
    }

    fetchWeather();
    const refresh = setInterval(fetchWeather, 30 * 60 * 1000);
    return () => {
      cancelled = true;
      abort.abort();
      clearInterval(refresh);
    };
  }, []);

  const { date: dateStr, time: timeStr, day: dayStr } = formatWeatherClock(time, weather?.timeZone || "America/New_York");

  const current = weather ? lookupWmo(weather.code) : null;

  const forecast = [];
  if (weather) {
    for (let i = 1; i <= 4 && i < weather.dates.length; i++) {
      forecast.push({
        day: forecastDay(weather.dates[i]),
        icon: lookupWmo(weather.codes[i]).icon,
        high: weather.highs[i],
        low: weather.lows[i]
      });
    }
  }

  return (
    <div
      className={`wclock is-draggable${dragging ? " is-dragging" : ""}`}
      aria-label="New York time and weather"
      data-file="WeatherClock.jsx"
      style={{
        transform: `translate(${offset.x * sceneScale}px, ${offset.y * sceneScale}px) scale(${sceneScale})`,
        transformOrigin: "top right"
      }}
      onPointerDown={handleDragStart}
    >
      <div className="wclock-screen">
        {weather?.city && (
          <div className="wclock-city">{weather.city}</div>
        )}
        <div className="wclock-row wclock-row-top">
          <span className="wclock-date">{dateStr}</span>
          <span className="wclock-time">{timeStr}</span>
          <span className="wclock-day">{dayStr}</span>
        </div>
        <div className="wclock-divider" />
        <div className="wclock-row wclock-row-now">
          {weather ? (
            <>
              <span className="wclock-icon-big" style={{ color: current.color }}>
                {current.icon}
              </span>
              <div className="wclock-now-temp">
                <span className="wclock-temp-big">
                  {weather.temp}°<span className="wclock-unit">F</span>
                </span>
                <div className="wclock-hilo">
                  <span className="wclock-high">{weather.highs[0]}°</span>
                  <span className="wclock-low">{weather.lows[0]}°</span>
                </div>
              </div>
            </>
          ) : (
            <span className="wclock-loading">{error ? "OFFLINE" : "SYNC..."}</span>
          )}
        </div>
        <div className="wclock-divider" />
        <div className="wclock-row wclock-row-fc">
          {forecast.length > 0
            ? forecast.map((f, i) => (
                <div key={i} className="wclock-day-block">
                  <div className="wclock-day-label">{f.day}</div>
                  <div className="wclock-day-icon" style={{ color: lookupWmo(weather.codes[i + 1]).color }}>
                    {f.icon}
                  </div>
                  <div className="wclock-day-high">{f.high}°</div>
                  <div className="wclock-day-low">{f.low}°</div>
                </div>
              ))
            : null}
        </div>
      </div>
    </div>
  );
}
