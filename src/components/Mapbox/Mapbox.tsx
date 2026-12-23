import type { ReactElement } from 'react'
import type {
  GeolocateControlInstance,
  GeolocateResultEvent,
  MapCallbacks,
  MapRef
} from 'react-map-gl/mapbox'
import type { DeckProps, PickingInfo } from 'deck.gl'
import type { MapboxOverlay } from '@deck.gl/mapbox'
import type { Palette } from 'cpt2js'

import type { RasterPointProperties } from 'weatherlayers-gl'
import type { TextureData } from 'weatherlayers-gl/client'

import React from 'react'

import {
  Map,
  NavigationControl,
  FullscreenControl,
  ScaleControl,
  GeolocateControl
} from 'react-map-gl/mapbox'

import 'mapbox-gl/dist/mapbox-gl.css'

import * as WeatherLayers from 'weatherlayers-gl'

import * as BASE from 'constants/basemap'
import { STORAGE_LAYER_KEY } from 'constants/localStorage'
import { WIND_LAYER_KEYS } from 'constants/layer/wind'
import { WEATHER_WNI_LAYER_KEYS, HIDE_TIMELINE_CONTROL_FOR_LAYERS } from 'constants/layer/weather_wni'
import { UNIT_FORMAT } from 'constants/layer/units'

import useLayerData from 'hooks/useLayerData'
import useHourlyWindForecast from 'hooks/useHourlyWindForecast'
import useHourlyWniForecast from 'hooks/useHourlyWniForecast'
import useLocalStorageLayer from 'hooks/useLocalStorageLayer'
import useTimelinePreload from 'hooks/useTimelinePreload'
import useUrlChange from 'hooks/useUrlChange'

import type { LayerKey } from 'types'

import { getUrlParams } from 'lib/url'
import {
  getVisibleLayerList,
  isWind,
  isWeatherWni
} from 'lib/layer'
import { convertMetersPerSecondsToKnots } from 'lib/units'
import {
  formatRasterPoint,
  getCircularDirectionDifference,
  getSpeedDifference,
  hasCrowdsourcedDataAt
} from 'lib/wind'
import type { WindPointReading } from 'lib/wind'
import { getDateTimeByLayerName } from 'lib/timeline'
import type { SailTimerOverlayApi, SailTimerViewport } from 'components/WeatherOverlay/WeatherOverlay'
import { setMetaData } from 'lib/meta'
import { isMobile as detectedMobile } from 'lib/device'
import { isWindTutorial } from 'lib/windTutorial'

import BrandMenu from 'components/Mapbox/BrandMenu'
import DeckGLOverlay from './DeckGLOverlay'
import LayerListMenu from './LayerListMenu'
import LegendControl from './LegendControl'
import TimelineControl from './TimelineControl'
import TooltipControl from './TooltipControl'
import WniLogo from './WniLogo'
import HourlyForecastButton from './HourlyForecastButton'
import HourlyWindForecast from './HourlyWindForecast'
import HourlyWniForecast from './HourlyWniForecast'

const isMobile = detectedMobile || isWindTutorial

interface DeckGLOverlayHoverEventProps extends PickingInfo {
  raster?: RasterPointProperties
}

type WindPopoverInfo = {
  kind: 'wind'
  source: 'center' | 'location' | 'tap'
  x: number
  y: number
  longitude?: number
  latitude?: number
  grib: WindPointReading
  crowdsourced?: WindPointReading
}

type SimplePopoverInfo = {
  kind: 'simple'
  source: 'tap'
  x: number
  y: number
  reading: WindPointReading
  precision: number
}

type PopoverInfo = WindPopoverInfo | SimplePopoverInfo | null

const WIND_TARGET_COLOR = '#7CFF00'
const WIND_POPOVER_BACKGROUND = '#071628'
const LOCATION_ACCESS_GRANTED_KEY = 'sailtimer-hourly-location-access-granted'
const LOCATION_COORDINATES_KEY = 'sailtimer-hourly-location-coordinates'
const TRANSPARENT_MAP_STYLE = { version: 8 as const, sources: {}, layers: [] }

type UserCoordinates = {
  longitude: number
  latitude: number
}

const getRememberedUserCoordinates = (): UserCoordinates | null => {
  if (typeof window === 'undefined') return null
  try {
    if (window.localStorage.getItem(LOCATION_ACCESS_GRANTED_KEY) !== 'true') return null

    const stored = JSON.parse(window.localStorage.getItem(LOCATION_COORDINATES_KEY) || 'null')
    return Number.isFinite(stored?.longitude) && Number.isFinite(stored?.latitude)
      ? { longitude: stored.longitude, latitude: stored.latitude }
      : null
  } catch {
    return null
  }
}

function Mapbox(): ReactElement {
  const isTransparentNativeOverlay = new URL(window.location.href).searchParams.get('transparentOverlay') === '1'
  const layerName = getUrlParams()
  const isWindLayer = isWind(layerName)
  const isWeatherWniLayer = isWeatherWni(layerName)
  // Native chart overlays show wind animation and readings without covering
  // the chart with the full-map wind-speed color field or its legend.
  const visibleList = getVisibleLayerList(layerName).filter(layer => (
    !(isTransparentNativeOverlay && isWindLayer)
      || (layer !== WIND_LAYER_KEYS.WIND_HEATMAP
        && layer !== WIND_LAYER_KEYS.WIND_DIRECTION_HEATMAP)
  ))

  const datetimes = getDateTimeByLayerName(layerName)

  const [isMapReady, setIsMapReady] = React.useState(false)
  const [timeline, setTimeline] = React.useState({
    index: 0,
    datetime: datetimes[0]
  })
  const [unit, setUnit] = React.useState<string>('')
  const [popoverInfo, setPopoverInfo] = React.useState<PopoverInfo>(null)
  const [zoom, setZoom] = React.useState(BASE.INITIAL_VIEW_STATE.zoom)
  const [initialUserCoordinates] = React.useState<UserCoordinates | null>(
    getRememberedUserCoordinates
  )
  const [userCoordinates, setUserCoordinates] = React.useState<UserCoordinates | null>(
    initialUserCoordinates
  )
  const supportsHourlyForecast = isWindLayer || isWeatherWniLayer
  const [locationError, setLocationError] = React.useState<string | null>(
    supportsHourlyForecast && isMobile && !initialUserCoordinates
      ? 'Allow location access to see the hourly forecast.'
      : null
  )
  const [showLocationHelp, setShowLocationHelp] = React.useState(false)
  const [isHourlyForecastOpen, setIsHourlyForecastOpen] = React.useState(
    supportsHourlyForecast && isMobile
  )

  const storageLayerValue = { name: layerName, list: visibleList }

  const {
    value: storageLayer,
    reset,
    toggle
  } = useLocalStorageLayer(
    // WNI's transparent overlay intentionally follows the parameter selected
    // in the full weather map (wind, waves, fog, temperature, etc.). Wind
    // keeps its overlay-specific storage because its transparent presentation
    // removes the colored heatmap without changing the full map preference.
    isWindTutorial ? `wind-tutorial-${new URLSearchParams(window.location.search).get('tutorialSession')}`
      : isTransparentNativeOverlay && !isWeatherWniLayer
      ? `${STORAGE_LAYER_KEY}-native-overlay`
      : STORAGE_LAYER_KEY,
    storageLayerValue
  )

  const { layerList, layerMenu } = useLayerData(storageLayer.name, timeline.index, zoom)
  const { getTimelinePreload } = useTimelinePreload(storageLayer.name, datetimes)
  const hourlyWindForecast = useHourlyWindForecast(
    userCoordinates,
    datetimes,
    isWindLayer && isMobile && isHourlyForecastOpen
  )
  const hourlyWniForecast = useHourlyWniForecast(
    userCoordinates,
    datetimes,
    isWeatherWniLayer && isMobile && isHourlyForecastOpen
  )

  const isWniWindLayer = storageLayer.list.includes(WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_WIND_UV)
  const isOceanCurrentLayer = storageLayer.list.includes(WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_OCEAN_CURRENT_UV)
  const hasTooltip = isWindLayer || isWeatherWniLayer
  const wniPickingLayerIds = React.useMemo((): string[] | undefined => {
    if (!isWeatherWniLayer) return undefined

    if (storageLayer.list.includes(WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_OCEAN_CURRENT_UV)) {
      return [WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_OCEAN_CURRENT_TOOLTIP]
    }
    if (storageLayer.list.includes(WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_WIND_UV)) {
      return [WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_WIND_TOOLTIP]
    }
    if (storageLayer.list.includes(WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_SIGWH_UV)) {
      return [WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_SIGWH_UV_TOOLTIP]
    }

    const scalarLayer = storageLayer.list.find(layer => [
      WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_INTPCP,
      WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_AIR_TEMPERATURE,
      WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_VISIBILITY,
      WEATHER_WNI_LAYER_KEYS.WEATHER_WNI_SST
    ].includes(layer))

    return scalarLayer ? [scalarLayer] : undefined
  }, [isWeatherWniLayer, storageLayer.list])

  const handleTimelineUpdate = React.useCallback((datetime: string) => {
    const timelineIndex = datetimes.findIndex(dt => dt === datetime)

    setTimeline({
      index: timelineIndex,
      datetime
    })
  }, [datetimes])

  const mapRef = React.useRef<MapRef>(null)
  const pendingNativeViewportRef = React.useRef<SailTimerViewport | null>(null)
  const geolocateControlRef = React.useRef<GeolocateControlInstance>(null)
  const tooltipControlRef = React.useRef<WeatherLayers.TooltipControl | null>(null)
  const overlayRef = React.useRef<MapboxOverlay | null>(null)
  const popoverRef = React.useRef<HTMLDivElement>(null)
  const popoverInfoRef = React.useRef<PopoverInfo>(null)
  const crowdsourcedImageRef = React.useRef<TextureData | undefined>(undefined)
  const mapPressStartRef = React.useRef<{ x: number, y: number } | null>(null)

  const crowdsourcedLayer = layerList.find(
    layer => layer.id === WIND_LAYER_KEYS.WIND_CROWDSOURCED_TOOLTIP
  )

  React.useEffect(() => {
    crowdsourcedImageRef.current = (
      crowdsourcedLayer?.props as unknown as { image?: TextureData } | undefined
    )?.image
  }, [crowdsourcedLayer])

  React.useEffect(() => {
    if (!isTransparentNativeOverlay) return

    const emitOverlayEvent = (name: string, detail: Record<string, unknown> = {}) => {
      const message = { source: 'sailtimer-overlay', version: '1.0', name, ...detail }
      window.dispatchEvent(new CustomEvent('sailtimer-overlay', { detail: message }))
      window.webkit?.messageHandlers?.sailTimerOverlay?.postMessage(message)
    }

    const applyViewport = (viewport: SailTimerViewport) => {
      if (!mapRef.current || !isMapReady) return
      mapRef.current.fitBounds(
        [[viewport.west, viewport.south], [viewport.east, viewport.north]],
        {
          bearing: viewport.bearing ?? 0,
          pitch: viewport.pitch ?? 0,
          duration: viewport.animated ? 150 : 0,
          padding: 0
        }
      )
      window.dispatchEvent(new Event('sailtimer-native-viewport'))
    }

    const setViewport = (viewport: SailTimerViewport) => {
      // Native hosts can report their chart bounds before the WNI layer and
      // Mapbox style have finished initializing. Retain the latest bounds and
      // apply them again when the requested renderer is ready.
      pendingNativeViewportRef.current = viewport
      applyViewport(viewport)
    }

    const api: SailTimerOverlayApi = {
      version: '1.0',
      setViewport,
      setVisible: visible => { if (mapRef.current) mapRef.current.getContainer().style.visibility = visible ? 'visible' : 'hidden' },
      pause: () => {},
      resume: () => {},
      resize: () => mapRef.current?.resize(),
      getState: () => ({ ready: isMapReady, visible: true, paused: false })
    }
    window.SailTimerOverlay = api
    emitOverlayEvent('bridgeReady', { apiVersion: api.version })
    if (isMapReady) {
      if (pendingNativeViewportRef.current) {
        applyViewport(pendingNativeViewportRef.current)
      }
      emitOverlayEvent('ready', { product: layerName })
    }

    return () => {
      if (window.SailTimerOverlay === api) delete window.SailTimerOverlay
    }

  }, [isMapReady, isTransparentNativeOverlay, layerName])

  /* Anchor point (top-center of the fixed lower-right wind popover box,
     relative to the map container) that the pointer line is drawn to. Recomputed
     whenever the box's content/size changes since a 2-line vs 5-line popover
     shifts where that corner sits. */
  const [popoverAnchor, setPopoverAnchor] = React.useState<{ x: number, y: number } | null>(null)
  const [popoverHeight, setPopoverHeight] = React.useState(0)

  /* Layout for the fixed wind popover box, computed against the lower-left
     mapbox controls stack (timeline + legend) so the two never collide and
     line up cleanly. On wide/landscape screens (iPad) there's room to sit
     beside the controls, top edge aligned to theirs. On narrow phone screens
     (iPhone), where the controls stack reflows taller and wider, there's no
     horizontal room, so the box instead sits stacked directly above the
     controls with its left edge aligned to theirs. */
  const [popoverLayout, setPopoverLayout] = React.useState<{
    mode: 'side' | 'stacked'
    top?: number
    left?: number
    bottom?: number
    width: number
  } | null>(null)

  useUrlChange((url) => {
    const urlParams = new URL(url)
    const currentLayerName = urlParams.searchParams.get(STORAGE_LAYER_KEY) || layerName

    const visibleList = getVisibleLayerList(currentLayerName)

    if (currentLayerName !== storageLayer.name) {
      reset({
        name: currentLayerName,
        list: visibleList
      })
    }
  })

  React.useEffect(() => {
    if (isWindTutorial && isMapReady && popoverInfo?.kind === 'wind') {
      window.dispatchEvent(new Event('sailtimer-tutorial-map-ready'))
    }
  }, [isMapReady, popoverInfo])

  const handleMapLoad: MapCallbacks['onLoad'] = () => {
    setIsMapReady(true)
  }

  const handlePick: DeckProps['onHover'] & DeckProps['onClick'] = (e: DeckGLOverlayHoverEventProps) => {
    const raster = e.raster
    if (!tooltipControlRef.current || !raster) return

    let convertedValue = raster.value

    if (isWindLayer || isWniWindLayer || isOceanCurrentLayer) {
      convertedValue = convertMetersPerSecondsToKnots(raster.value)
    }

    setUnit(UNIT_FORMAT[e.layer?.id as LayerKey] || '')
    tooltipControlRef.current.updatePickingInfo({
      ...e,
      raster: {
        ...raster,
        value: convertedValue
      }
    })
  }

  const pickWindDataAt = React.useCallback((x: number, y: number): {
    grib: WindPointReading
    crowdsourced?: WindPointReading
  } | null => {
    if (!overlayRef.current) return null

    const convertToKnots = isWindLayer || isWniWindLayer || isOceanCurrentLayer

    let gribInfo: DeckGLOverlayHoverEventProps | null
    let crowdInfo: DeckGLOverlayHoverEventProps | null
    try {
      gribInfo = overlayRef.current.pickObject({
        x,
        y,
        layerIds: [WIND_LAYER_KEYS.WIND_TOOLTIP]
      }) as DeckGLOverlayHoverEventProps | null

      crowdInfo = overlayRef.current.pickObject({
        x,
        y,
        layerIds: [WIND_LAYER_KEYS.WIND_CROWDSOURCED_TOOLTIP]
      }) as DeckGLOverlayHoverEventProps | null
    } catch {
      // Deck may not have created its picking framebuffer during the first
      // render yet. Startup/location effects retry once the overlay is ready.
      return null
    }

    if (!gribInfo?.raster) return null

    const lngLat = mapRef.current?.unproject([x, y])
    const hasCrowdsourcedData = Boolean(
      crowdInfo?.raster
      && lngLat
      && hasCrowdsourcedDataAt(crowdsourcedImageRef.current, lngLat.lng, lngLat.lat)
    )

    const grib = formatRasterPoint(
      gribInfo.raster,
      UNIT_FORMAT[WIND_LAYER_KEYS.WIND_TOOLTIP as LayerKey] || '',
      convertToKnots
    )
    const crowdsourced = hasCrowdsourcedData && crowdInfo?.raster
      ? formatRasterPoint(
        crowdInfo.raster,
        UNIT_FORMAT[WIND_LAYER_KEYS.WIND_CROWDSOURCED_TOOLTIP as LayerKey] || '',
        convertToKnots
      )
      : undefined

    return {
      grib,
      crowdsourced
    }
  }, [isWindLayer, isWniWindLayer, isOceanCurrentLayer])

  const handleMobileClick = (e: DeckGLOverlayHoverEventProps) => {
    const x = e.x ?? 0
    const y = e.y ?? 0

    if (isWindLayer) {
      const reading = pickWindDataAt(x, y)
      if (!reading) return

      const lngLat = mapRef.current?.unproject([x, y])

      const nextPopover: WindPopoverInfo = {
        kind: 'wind',
        source: 'tap',
        x,
        y,
        longitude: lngLat?.lng,
        latitude: lngLat?.lat,
        ...reading
      }

      /* Keep the imperative ref in sync immediately. A tap can arrive at the
         end of a small pan, before React has committed the state update; the
         following move-end event must not restore the previous target. */
      popoverInfoRef.current = nextPopover
      setPopoverInfo(nextPopover)
      return
    }

    if (!e.raster) return

    const pickedLayerId = wniPickingLayerIds?.[0] || e.layer?.id || ''
    const isPickedOceanCurrent = pickedLayerId.includes('ocean_current')
    const isPickedWind = pickedLayerId.includes('wind_uv')
    const isPickedWave = pickedLayerId.includes('sigwh')
    const simpleUnit = isPickedOceanCurrent || isPickedWind
      ? 'knots'
      : isPickedWave
        ? 'feet'
        : UNIT_FORMAT[pickedLayerId as LayerKey] || ''

    const nextPopover: SimplePopoverInfo = {
      kind: 'simple',
      source: 'tap',
      x,
      y,
      precision: isPickedOceanCurrent ? 1 : 0,
      reading: formatRasterPoint(
        e.raster,
        simpleUnit,
        isWindLayer || isPickedWind || isPickedOceanCurrent
      )
    }
    popoverInfoRef.current = nextPopover
    setPopoverInfo(nextPopover)
  }

  React.useEffect(() => {
    popoverInfoRef.current = popoverInfo
  }, [popoverInfo])

  const applyUserCoordinates = React.useCallback((coords: GeolocationCoordinates) => {
    const nextCoordinates = {
      longitude: coords.longitude,
      latitude: coords.latitude
    }

    setUserCoordinates(nextCoordinates)
    window.localStorage.setItem(LOCATION_ACCESS_GRANTED_KEY, 'true')
    window.localStorage.setItem(LOCATION_COORDINATES_KEY, JSON.stringify(nextCoordinates))
    setLocationError(null)
    setShowLocationHelp(false)
  }, [])

  /* Reuse Mapbox's GeolocateControl for the hourly forecast. This is the same
     request path used by the established map UI and, importantly, preserves
     Mobile Safari's required user gesture through its two permission layers. */
  const requestUserLocation = React.useCallback(() => {
    if (!geolocateControlRef.current) {
      setLocationError(null)
      setShowLocationHelp(false)
      navigator.geolocation?.getCurrentPosition(
        ({ coords }) => applyUserCoordinates(coords),
        () => {
          setLocationError('Location access is blocked for SailTimer.')
          setShowLocationHelp(true)
        },
        {
          enableHighAccuracy: false,
          timeout: 10000,
          maximumAge: 300000
        }
      )
      return
    }

    setLocationError(null)
    setShowLocationHelp(false)
    geolocateControlRef.current.trigger()

    /* Mapbox visibly locates and moves the map in Mobile Safari, but WebKit can
       omit the wrapper's `geolocate` event after a permission transition. Read
       the same granted position directly as a fallback so the hourly forecast
       always receives the coordinates represented by Mapbox's blue dot. */
    navigator.geolocation?.getCurrentPosition(
      ({ coords }) => applyUserCoordinates(coords),
      () => {
        // GeolocateControl owns the user-facing error state via onError.
      },
      {
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 300000
      }
    )
  }, [applyUserCoordinates])

  React.useEffect(() => {
    if (
      !supportsHourlyForecast
      || !isMobile
      || !isMapReady
      || !isHourlyForecastOpen
      || userCoordinates
    ) return

    let permissionStatus: PermissionStatus | null = null
    let disposed = false

    const handlePermissionChange = () => {
      if (disposed || !permissionStatus) return

      if (permissionStatus.state === 'granted') {
        setLocationError(null)
        setShowLocationHelp(false)
        requestUserLocation()
      } else if (permissionStatus.state === 'prompt') {
        setLocationError('Allow location access to see the hourly forecast.')
        setShowLocationHelp(false)
      } else {
        setLocationError('Location access is blocked for SailTimer.')
        setShowLocationHelp(true)
      }
    }

    const requestIfAlreadyGranted = async () => {
      if (!navigator.permissions?.query) return

      try {
        const nextPermissionStatus = await navigator.permissions.query({ name: 'geolocation' })
        if (disposed) return

        if (permissionStatus !== nextPermissionStatus) {
          permissionStatus?.removeEventListener('change', handlePermissionChange)
          permissionStatus = nextPermissionStatus
          permissionStatus.addEventListener('change', handlePermissionChange)
        }

        if (permissionStatus.state === 'granted') {
          requestUserLocation()
        } else if (permissionStatus.state === 'denied') {
          setLocationError('Location access is blocked for SailTimer.')
          setShowLocationHelp(true)
        } else {
          setLocationError('Allow location access to see the hourly forecast.')
          setShowLocationHelp(false)
        }
      } catch {
        // Some embedded browsers expose Permissions API without geolocation.
        // Keep the explicit request button available in that case.
      }
    }

    requestIfAlreadyGranted()

    const retryWhenReturning = () => {
      if (document.visibilityState === 'visible') requestIfAlreadyGranted()
    }

    window.addEventListener('focus', retryWhenReturning)
    window.addEventListener('pageshow', retryWhenReturning)
    document.addEventListener('visibilitychange', retryWhenReturning)

    return () => {
      disposed = true
      permissionStatus?.removeEventListener('change', handlePermissionChange)
      window.removeEventListener('focus', retryWhenReturning)
      window.removeEventListener('pageshow', retryWhenReturning)
      document.removeEventListener('visibilitychange', retryWhenReturning)
    }
  }, [isHourlyForecastOpen, isMapReady, requestUserLocation, supportsHourlyForecast, userCoordinates])

  const updateCenterPopover = React.useCallback((): boolean => {
    if (!isWindLayer || !isMobile || !mapRef.current) return false

    /* A tapped or GPS target is intentional. The automatic center target must
       follow a later native chart viewport instead of remaining offscreen. */
    if (
      popoverInfoRef.current?.kind === 'wind'
      && popoverInfoRef.current.source !== 'center'
      && typeof popoverInfoRef.current.longitude === 'number'
      && typeof popoverInfoRef.current.latitude === 'number'
    ) return true

    const container = mapRef.current.getContainer()
    const x = container.clientWidth / 2
    const y = container.clientHeight / 2
    const reading = pickWindDataAt(x, y)
    const lngLat = mapRef.current.unproject([x, y])

    setPopoverInfo(prev => {
      if (
        prev?.kind === 'wind'
        && prev.source !== 'center'
        && typeof prev.longitude === 'number'
        && typeof prev.latitude === 'number'
      ) return prev

      return reading
        ? {
            kind: 'wind',
            source: 'center',
            x,
            y,
            longitude: lngLat.lng,
            latitude: lngLat.lat,
            ...reading,
            /* An automatic startup target is only a neutral map anchor. Do
               not claim a crowdsourced measurement until the device location
               is resolved or the user explicitly selects a point. */
            crowdsourced: undefined
          }
        : null
    })

    return Boolean(reading)
  }, [isWindLayer, pickWindDataAt])

  /* Location approval can trigger a camera animation and a layer refresh.
     Re-pick at the granted geographic position until the raster is ready so
     the target and its information box never disappear after permission is
     accepted, including inside iOS WKWebView/Safari. */
  React.useEffect(() => {
    if (!isMapReady || !isWindLayer || !isMobile || !userCoordinates || !mapRef.current) return

    let timeoutId = 0
    let disposed = false
    const startedAt = Date.now()
    const RETRY_MS = 150
    const TIMEOUT_MS = 5000

    const attempt = () => {
      if (disposed || !mapRef.current) return

      const point = mapRef.current.project([
        userCoordinates.longitude,
        userCoordinates.latitude
      ])
      const container = mapRef.current.getContainer()
      const isOnMap = point.x >= 0
        && point.y >= 0
        && point.x <= container.clientWidth
        && point.y <= container.clientHeight
      const reading = isOnMap ? pickWindDataAt(point.x, point.y) : null

      if (reading) {
        const nextPopover: WindPopoverInfo = {
          kind: 'wind',
          source: 'location',
          x: point.x,
          y: point.y,
          longitude: userCoordinates.longitude,
          latitude: userCoordinates.latitude,
          ...reading
        }

        popoverInfoRef.current = nextPopover
        setPopoverInfo(nextPopover)
        return
      }

      if (Date.now() - startedAt < TIMEOUT_MS) {
        timeoutId = window.setTimeout(attempt, RETRY_MS)
      }
    }

    attempt()

    return () => {
      disposed = true
      window.clearTimeout(timeoutId)
    }
  }, [isMapReady, isWindLayer, pickWindDataAt, userCoordinates])

  /* Show the default centered popover once the weather raster is pickable.
     In a native chart overlay, the host may set its viewport after Mapbox's
     load event and the raster can arrive well after the hourly table. Keep
     retrying while mounted instead of giving up after a fixed startup window;
     updateCenterPopover stops immediately once a tap or location takes over. */
  React.useEffect(() => {
    if (!isMapReady || !isWindLayer || !isMobile) return

    let timeoutId = 0
    const RETRY_MS = 500

    const attempt = () => {
      if (updateCenterPopover()) return

      timeoutId = window.setTimeout(attempt, RETRY_MS)
    }

    const retryAfterNativeViewport = () => {
      window.clearTimeout(timeoutId)
      timeoutId = window.setTimeout(attempt, RETRY_MS)
    }

    window.addEventListener('sailtimer-native-viewport', retryAfterNativeViewport)
    attempt()

    return () => {
      window.removeEventListener('sailtimer-native-viewport', retryAfterNativeViewport)
      window.clearTimeout(timeoutId)
    }
  }, [isMapReady, isWindLayer, updateCenterPopover])

  /* The wind popover box sits fixed in the lower-right corner; track its
     top-left corner (the point nearest the map) so the pointer line always
     connects cleanly to it, including when its size changes. */
  React.useLayoutEffect(() => {
    const element = popoverRef.current
    const container = mapRef.current?.getContainer()

    if (!element || !container || !popoverInfo || popoverInfo.kind !== 'wind') {
      setPopoverAnchor(null)
      setPopoverHeight(0)
      return
    }

    const updateAnchor = () => {
      const containerRect = container.getBoundingClientRect()
      const boxRect = element.getBoundingClientRect()

      setPopoverAnchor({
        x: boxRect.left - containerRect.left + boxRect.width / 2,
        y: boxRect.top - containerRect.top
      })
      setPopoverHeight(boxRect.height)
    }

    updateAnchor()

    const resizeObserver = new ResizeObserver(updateAnchor)
    resizeObserver.observe(element)

    return () => resizeObserver.disconnect()
  }, [popoverInfo, popoverLayout])

  React.useLayoutEffect(() => {
    const container = mapRef.current?.getContainer()
    const controls = document.getElementsByClassName('mapboxgl-ctrl-bottom-left')[0] as HTMLElement | undefined
    const popover = popoverRef.current

    if (!isMapReady || !container || !controls) {
      setPopoverLayout(null)
      return
    }

    const MARGIN = 16
    const GAP = 16
    const MAX_WIDTH = 420
    const MIN_SIDE_BY_SIDE_WIDTH = 240

    const updateLayout = () => {
      const containerRect = container.getBoundingClientRect()

      /* The container itself includes an empty helper element (mapbox-gl's
         own `.mapboxgl-ctrl` placeholder) with its own margin, so its own
         bounding box sits a few pixels off from where the visible
         timeline/legend boxes actually start. Measure the union of the
         visible children instead so the alignment matches what's on screen. */
      const visibleRects = [...controls.children]
        .map(el => el.getBoundingClientRect())
        .filter(rect => rect.width > 0 && rect.height > 0)

      if (!visibleRects.length) {
        setPopoverLayout(null)
        return
      }

      const controlsRect = {
        top: Math.min(...visibleRects.map(r => r.top)),
        left: Math.min(...visibleRects.map(r => r.left)),
        right: Math.max(...visibleRects.map(r => r.right))
      }

      const controlsTop = controlsRect.top - containerRect.top
      const controlsLeft = controlsRect.left - containerRect.left
      const controlsRight = controlsRect.right - containerRect.left
      const availableSideWidth = containerRect.width - MARGIN - controlsRight - GAP

      if (availableSideWidth >= MIN_SIDE_BY_SIDE_WIDTH) {
        /* iPad/wide: this overlay's absolute containing block cannot reliably
           use CSS `bottom` in Mobile Safari. Keep a top coordinate, reserving
           enough measured/fallback height for either the compact GRIB box or
           the complete five-line crowdsourced comparison. */
        const measuredHeight = popover?.getBoundingClientRect().height || 0
        const reservedHeight = Math.max(
          measuredHeight,
          popoverInfo?.kind === 'wind' && popoverInfo.crowdsourced ? 150 : 72
        )
        /* Mapbox's bottom-left control wrapper reports an inflated height in
           iPad Safari. Use the visible legend's known compact footprint as the
           alignment baseline instead of trusting that wrapper measurement. */
        const LEGEND_BASELINE_HEIGHT = 56
        const bottomAlignedTop = controlsTop - Math.max(0, reservedHeight - LEGEND_BASELINE_HEIGHT)

        setPopoverLayout({
          mode: 'side',
          top: Math.max(MARGIN, bottomAlignedTop),
          width: Math.min(MAX_WIDTH, availableSideWidth)
        })
      } else {
        // iPhone/narrow: sits above the controls, left edge aligned to theirs.
        setPopoverLayout({
          mode: 'stacked',
          left: controlsLeft,
          bottom: containerRect.height - controlsTop + GAP,
          width: Math.min(MAX_WIDTH, containerRect.width - controlsLeft - MARGIN)
        })
      }
    }

    updateLayout()

    const resizeObserver = new ResizeObserver(updateLayout)
    resizeObserver.observe(controls)
    resizeObserver.observe(container)
    if (popover) resizeObserver.observe(popover)
    window.addEventListener('resize', updateLayout)
    window.visualViewport?.addEventListener('resize', updateLayout)
    window.visualViewport?.addEventListener('scroll', updateLayout)

    return () => {
      resizeObserver.disconnect()
      window.removeEventListener('resize', updateLayout)
      window.visualViewport?.removeEventListener('resize', updateLayout)
      window.visualViewport?.removeEventListener('scroll', updateLayout)
    }
  }, [isMapReady, popoverInfo])

  const handleGeolocate = (position: GeolocateResultEvent) => {
    if (position?.coords) applyUserCoordinates(position.coords)
  }

  const handleGeolocateError = () => {
    window.localStorage.removeItem(LOCATION_ACCESS_GRANTED_KEY)
    window.localStorage.removeItem(LOCATION_COORDINATES_KEY)
    setUserCoordinates(null)
    setLocationError('Location access is blocked for SailTimer.')
    setShowLocationHelp(true)
  }

  const handleMapClick: NonNullable<MapCallbacks['onClick']> = (event) => {
    if (isWeatherWniLayer && overlayRef.current) {
      const picked = overlayRef.current.pickObject({
        x: event.point.x,
        y: event.point.y,
        layerIds: wniPickingLayerIds
      }) as DeckGLOverlayHoverEventProps | null

      if (picked?.raster) {
        handleMobileClick({
          ...picked,
          x: event.point.x,
          y: event.point.y
        })
      } else {
        popoverInfoRef.current = null
        setPopoverInfo(null)
      }
      return
    }

    handleMobileClick({
      x: event.point.x,
      y: event.point.y
    } as DeckGLOverlayHoverEventProps)
  }

  const handleMapPressStart = (event: { point: { x: number, y: number } }) => {
    mapPressStartRef.current = { x: event.point.x, y: event.point.y }
  }

  const handleMapPressEnd = (event: { point: { x: number, y: number } }) => {
    const start = mapPressStartRef.current
    mapPressStartRef.current = null
    if (!start) return

    const distance = Math.hypot(event.point.x - start.x, event.point.y - start.y)

    /* Mobile fingers rarely land and lift on the exact same pixel. Preserve
       genuine pans, but treat a short movement as a tap and select its final
       position even when Mapbox suppresses its regular click event. */
    if (distance <= 18) handleMapClick(event as Parameters<typeof handleMapClick>[0])
  }

  /* prevent issue with WebGL context is having problems 
     with buffer reinitialization on show\hide layers */
  const visibleLayers = React.useMemo(() => {
    // Native overlays have no layer menu, so do not inherit an old browser
    // preference that may have disabled animation or crowdsourced particles.
    // Always render both wind streams and the barbs in this presentation.
    const activeLayerIds = isTransparentNativeOverlay && isWindLayer
      ? [
          WIND_LAYER_KEYS.WIND_ANIMATION,
          WIND_LAYER_KEYS.WIND_CROWDSOURCED_UV,
          WIND_LAYER_KEYS.WIND_BARBS,
          WIND_LAYER_KEYS.WIND_TOOLTIP,
          WIND_LAYER_KEYS.WIND_CROWDSOURCED_TOOLTIP
        ]
      : storageLayer.list

    return layerList
      .filter(({ id }) => activeLayerIds.some(layer => id.includes(layer)))
      .map(layerItem => {
        const props = { ...layerItem.props, visible: true }
        return layerItem.clone(props)
      })
  }, [isTransparentNativeOverlay, isWindLayer, layerList, storageLayer.list])

  const isWindHeatMapLayer = React.useMemo(() => {
    return storageLayer.list.includes(WIND_LAYER_KEYS.WIND_HEATMAP)
  }, [storageLayer.list])

  const visibilityTimelineControl = React.useMemo(() => {
    return HIDE_TIMELINE_CONTROL_FOR_LAYERS.every(layer => !storageLayer.list.includes(layer))
  }, [storageLayer.list])

  React.useEffect(() => {
    setMetaData({ isWindLayer })
  }, [isWindLayer])

  const renderWindRow = (reading: WindPointReading, colorClassName: string): ReactElement => (
    <div className={`flex items-center justify-center gap-1.5 whitespace-nowrap text-[clamp(18px,4.5vw,22px)] leading-none font-bold ${colorClassName}`}>
      <span>{reading.directionLabel}</span>

      {typeof reading.direction === 'number' && (
        <svg
          width='22'
          height='22'
          viewBox='0 0 24 24'
          style={{
            transform: `rotate(${(reading.direction + 180) % 360}deg)`
          }} //OUTWARD
        >
          <path
            d='M12 2 L12 22 M12 2 L8 6 M12 2 L16 6'
            stroke='currentColor'
            strokeWidth='2'
            fill='none'
          />
        </svg>
      )}

      <span>{Math.round(reading.value)} {reading.unit}</span>
    </div>
  )

  const handleMapMove: MapCallbacks['onMove'] = (evt) => {
    setZoom(evt.viewState.zoom)

    setPopoverInfo(prev => {
      if (
        prev?.kind !== 'wind'
        || typeof prev.longitude !== 'number'
        || typeof prev.latitude !== 'number'
        || !mapRef.current
      ) return prev

      const point = mapRef.current.project([prev.longitude, prev.latitude])

      if (point.x === prev.x && point.y === prev.y) return prev
      return { ...prev, x: point.x, y: point.y }
    })
  }

  return (
    <div className={isTransparentNativeOverlay ? 'sailtimer-native-weather-overlay' : 'contents'}>
      {!isTransparentNativeOverlay && <div className='absolute top-[10px] right-[10px] z-10 flex gap-2'>
        {!isWindTutorial && <BrandMenu isWindLayer={isWindLayer} />}

        <LayerListMenu
          menuList={layerMenu}
          layersId={storageLayer.list}
          toggle={toggle}
        />
      </div>}

      {!isMapReady && (
        <div className='absolute top-0 left-0 w-full h-full flex items-center justify-center bg-black/30 z-20'>
          <p className='text-[2vw] text-white text-shadow-lg'>Map is loading...</p>
        </div>
      )}

      <Map
        ref={mapRef}
        onLoad={handleMapLoad}
        style={isWindTutorial ? { ...BASE.MAP_STYLE, height: '100%' } : BASE.MAP_STYLE}
        mapboxAccessToken={BASE.MAPBOX_ACCESS_TOKEN}
        mapStyle={isTransparentNativeOverlay ? TRANSPARENT_MAP_STYLE : BASE.BASEMAP_VECTOR_STYLE_URL}
        initialViewState={initialUserCoordinates
          ? {
              ...BASE.INITIAL_VIEW_STATE,
              longitude: initialUserCoordinates.longitude,
              latitude: initialUserCoordinates.latitude
            }
          : BASE.INITIAL_VIEW_STATE
        }
        clickTolerance={14}
        dragPan={!isTransparentNativeOverlay}
        scrollZoom={!isTransparentNativeOverlay}
        boxZoom={!isTransparentNativeOverlay}
        dragRotate={!isTransparentNativeOverlay}
        keyboard={!isTransparentNativeOverlay}
        doubleClickZoom={!isTransparentNativeOverlay}
        touchZoomRotate={!isTransparentNativeOverlay}
        renderWorldCopies={false}
        onMove={handleMapMove}
        onMoveEnd={isMobile ? updateCenterPopover : undefined}
        onClick={isMobile ? handleMapClick : undefined}
        onMouseDown={isMobile ? handleMapPressStart : undefined}
        onMouseUp={isMobile ? handleMapPressEnd : undefined}
        onTouchStart={isMobile ? handleMapPressStart : undefined}
        onTouchEnd={isMobile ? handleMapPressEnd : undefined}
      >
        {!isTransparentNativeOverlay && <GeolocateControl
          {...BASE.MAP_VIEW_CONTROLS_PROPS}
          ref={geolocateControlRef}
          onGeolocate={handleGeolocate}
          onError={handleGeolocateError}
          showAccuracyCircle={false}
        />}

        {!isTransparentNativeOverlay && !isWindTutorial && <FullscreenControl {...BASE.MAP_VIEW_CONTROLS_PROPS} />}
        {!isTransparentNativeOverlay && <NavigationControl {...BASE.MAP_VIEW_CONTROLS_PROPS} />}

        {!isTransparentNativeOverlay && <ScaleControl
          unit='nautical'
          position='bottom-right'
        />}

        {visibilityTimelineControl && !(supportsHourlyForecast && isMobile) && (
          <TimelineControl
            datetimes={datetimes}
            datetime={timeline.datetime}
            onUpdate={handleTimelineUpdate}
            onPreload={getTimelinePreload}
            fps={2}
          />
        )}

        {isWindLayer && isMobile && isHourlyForecastOpen && (
          <HourlyWindForecast
            forecasts={hourlyWindForecast.forecasts}
            selectedDatetime={timeline.datetime}
            isLocating={!userCoordinates && !locationError}
            locationError={locationError}
            showLocationHelp={showLocationHelp}
            forecastError={hourlyWindForecast.error}
            onRequestLocation={requestUserLocation}
            onSelect={handleTimelineUpdate}
            onClose={() => setIsHourlyForecastOpen(false)}
            isNativeOverlay={isTransparentNativeOverlay}
          />
        )}

        {isWeatherWniLayer && isMobile && isHourlyForecastOpen && (
          <HourlyWniForecast
            forecasts={hourlyWniForecast.forecasts}
            selectedDatetime={timeline.datetime}
            isLocating={!userCoordinates && !locationError}
            locationError={locationError}
            showLocationHelp={showLocationHelp}
            forecastError={hourlyWniForecast.error}
            onRequestLocation={requestUserLocation}
            onSelect={handleTimelineUpdate}
            onClose={() => setIsHourlyForecastOpen(false)}
            isNativeOverlay={isTransparentNativeOverlay}
          />
        )}

        {supportsHourlyForecast && isMobile && !isHourlyForecastOpen && (
          <HourlyForecastButton
            bottomOffset={popoverHeight > 0
              ? Math.max((popoverLayout?.bottom ?? 0) + popoverHeight + 12, 180)
              : popoverInfo
                ? 180
                : undefined}
            onClick={() => setIsHourlyForecastOpen(true)}
          />
        )}

        {hasTooltip && (
          isMobile && popoverInfo
            ? popoverInfo.kind === 'wind'
              ? (
                <>
                  {popoverAnchor && (
                    <svg
                      className='absolute inset-0 z-40 w-full h-full pointer-events-none'
                    >
                      <line
                        x1={popoverInfo.x}
                        y1={popoverInfo.y}
                        x2={popoverAnchor.x}
                        y2={popoverAnchor.y}
                        stroke='rgb(3 7 18 / 0.9)'
                        strokeWidth={5}
                        strokeDasharray='4 4'
                      />
                      <line
                        x1={popoverInfo.x}
                        y1={popoverInfo.y}
                        x2={popoverAnchor.x}
                        y2={popoverAnchor.y}
                        stroke={WIND_TARGET_COLOR}
                        strokeWidth={2}
                        strokeDasharray='4 4'
                      />
                    </svg>
                  )}

                  <div
                    className='absolute z-40 pointer-events-none drop-shadow-[0_1px_2px_rgb(0_0_0/0.9)]'
                    style={{ left: popoverInfo.x, top: popoverInfo.y, transform: 'translate(-50%, -50%)' }}
                  >
                    <span
                      className='absolute -inset-3 rounded-full border-2 border-[#7CFF00] opacity-70 animate-ping'
                      style={{ animationDuration: '1.6s' }}
                    />
                    <span
                      className='absolute -inset-1.5 rounded-full border-2 border-[#7CFF00] opacity-80 animate-ping'
                      style={{ animationDuration: '1.6s', animationDelay: '0.3s' }}
                    />
                    <span className='relative block w-3 h-3 rounded-full bg-[#7CFF00] ring-2 ring-gray-950' />
                  </div>

                  <div
                    ref={popoverRef}
                    className={`absolute z-50 pointer-events-none select-none shadow-lg p-2 rounded border flex flex-col gap-1 text-center ${
                      popoverLayout === null ? 'bottom-12 right-4 w-96 max-w-[90vw]' : ''
                    }`}
                    style={{
                      backgroundColor: WIND_POPOVER_BACKGROUND,
                      borderColor: WIND_TARGET_COLOR,
                      borderWidth: 1.5,
                      ...(popoverLayout
                        ? popoverLayout.mode === 'side'
                          ? { width: popoverLayout.width, top: popoverLayout.top, right: 16 }
                          : { width: popoverLayout.width, left: popoverLayout.left, bottom: popoverLayout.bottom }
                        : {})
                    }}
                  >
                    {popoverInfo.crowdsourced && (
                      <>
                        <span className='text-xs text-[#f501f9] text-balance'>
                          Crowdsourced Measurements - cell .01 x .01 nm
                        </span>

                        {renderWindRow(popoverInfo.crowdsourced, 'text-[#f501f9]')}
                      </>
                    )}

                    <span className='text-xs text-white text-balance'>
                      GRIB Forecast - cell 15 x 15 nm
                    </span>

                    {renderWindRow(popoverInfo.grib, 'text-white')}

                    {popoverInfo.crowdsourced && (
                      <span className='mt-3 flex flex-col items-center justify-center gap-0.5 px-1 text-[13px] leading-tight font-bold tracking-tight text-[#ff6257]'>
                        <span className='text-center'>
                          Increased Accuracy with Crowdsourced Measurements:
                        </span>
                        <span>
                          Wind Direction{' '}
                          {typeof popoverInfo.grib.direction === 'number' && typeof popoverInfo.crowdsourced.direction === 'number'
                            ? Math.round(getCircularDirectionDifference(popoverInfo.grib.direction, popoverInfo.crowdsourced.direction))
                            : '—'
                          }°, Speed {Math.round(getSpeedDifference(popoverInfo.grib.value, popoverInfo.crowdsourced.value))} knots
                        </span>
                      </span>
                    )}
                  </div>
                </>
              )
              : (
                <div
                  className='absolute z-50 bg-white shadow-lg p-1 rounded flex items-center gap-1'
                  style={{
                    left: popoverInfo.x,
                    top: popoverInfo.y,
                    transform: 'translate(-50%, -100%)'
                  }}
                >
                  <span>
                    {popoverInfo.reading.directionLabel}
                  </span>

                  {typeof popoverInfo.reading.direction === 'number' && (
                    <svg
                      width='14'
                      height='14'
                      viewBox='0 0 24 24'
                      style={{
                        transform: `rotate(${(popoverInfo.reading.direction + 180) % 360}deg)`
                      }} //OUTWARD
                    >
                      <path
                        d='M12 2 L12 22 M12 2 L8 6 M12 2 L16 6'
                        stroke='black'
                        strokeWidth='2'
                        fill='none'
                      />
                    </svg>
                  )}

                  <span>
                    {popoverInfo.reading.value.toFixed(popoverInfo.precision)} {popoverInfo.reading.unit}
                  </span>
                </div>
              )
            : (
              <TooltipControl
                mapInstance={mapRef}
                ref={tooltipControlRef}
                unitFormat={{
                  unit,
                  ...(isOceanCurrentLayer
                    ? { decimals: 1 }
                    : {}
                  )
                }}
                directionFormat={WeatherLayers.DirectionFormat.CARDINAL3}
              />
            )
        )}

        {isWindHeatMapLayer && !(isTransparentNativeOverlay && isWindLayer) && (
          <LegendControl
            title='Wind speed'
            unitFormat={{ unit: 'knots' }}
            palette={BASE.WIND_SPEED_PALETTE_1_40 as Palette}
          />
        )}

        {!isTransparentNativeOverlay && !isWindLayer && <WniLogo />}

        <DeckGLOverlay
          ref={overlayRef}
          interleaved={!isTransparentNativeOverlay}
          views={BASE.MAP_VIEW}
          controller={!isTransparentNativeOverlay}
          onHover={isMobile ? undefined : handlePick}
          onClick={isMobile ? undefined : handlePick}
          layers={visibleLayers}
        />
      </Map>
    </div>
  )
}

export default Mapbox
