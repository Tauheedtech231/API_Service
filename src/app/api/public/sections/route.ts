/* eslint-disable @typescript-eslint/no-explicit-any */
// app/api/public/sections/route.ts
import { NextRequest, NextResponse } from 'next/server';
import mysql from 'mysql2/promise';
import { readFile } from 'fs/promises';
import path from 'path';

// Debug environment variables
console.log('🔍 [ENV DEBUG] Checking environment variables:');
console.log('DB_HOST:', process.env.DB_HOST ? '✅ EXISTS' : '❌ MISSING');
console.log('DB_USER:', process.env.DB_USER ? '✅ EXISTS' : '❌ MISSING');
console.log('DB_PASSWORD:', process.env.DB_PASSWORD ? '✅ EXISTS (hidden)' : '❌ MISSING');
console.log('DB_NAME:', process.env.DB_NAME ? '✅ EXISTS' : '❌ MISSING');

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  connectTimeout: 60000,
});

const STORAGE_BASE = process.env.STORAGE_PATH || '/storage';

// CORS headers
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function GET(request: NextRequest) {
  try {
    const college_id = request.nextUrl.searchParams.get('college_id');
    const section_name = request.nextUrl.searchParams.get('section_name');
    const template_id = request.nextUrl.searchParams.get('template_id');
    
    console.log('📥 [API] Request received:', { college_id, section_name, template_id });
    
    if (!college_id || !section_name) {
      console.log('❌ [API] Missing parameters');
      return NextResponse.json({ error: 'Missing parameters: college_id and section_name required' }, { status: 400, headers: corsHeaders });
    }
    
    // Test database connection first
    let connection;
    try {
      connection = await pool.getConnection();
      console.log('✅ Database connected successfully');
    } catch (connError) {
      console.error('❌ Database connection failed:', connError);
      return NextResponse.json({ 
        error: 'Database connection failed', 
        details: connError instanceof Error ? connError.message : 'Unknown error' 
      }, { status: 500, headers: corsHeaders });
    }
    
    try {
      // ✅ STEP 1: Get college's template
      let collegeTemplateId = template_id;
      if (!collegeTemplateId) {
        const [colleges] = await connection.execute(
          `SELECT template_id FROM colleges WHERE id = ?`,
          [college_id]
        );
        collegeTemplateId = (colleges as any[])[0]?.template_id;
      }
      
      console.log(`📌 College ${college_id} uses template: ${collegeTemplateId}`);
      
      // ✅ STEP 2: Check if section swap exists for this college
      const [overrides] = await connection.execute(
        `SELECT source_template_id, source_section_key 
         FROM college_template_sections 
         WHERE college_id = ? AND section_name = ? AND is_active = 1
         LIMIT 1`,
        [college_id, section_name.toLowerCase()]
      );
      
      let actualTemplateId = collegeTemplateId;
      let actualSectionKey = section_name.toLowerCase();
      let isSwapped = false;
      let swapSourceTemplateId = null;
      
      if ((overrides as any[]).length > 0) {
        const override = (overrides as any[])[0];
        actualTemplateId = override.source_template_id;
        actualSectionKey = override.source_section_key || section_name.toLowerCase();
        isSwapped = true;
        swapSourceTemplateId = actualTemplateId;
        console.log(`🔄 [API] Section swapped: Template ${collegeTemplateId} → Template ${actualTemplateId}, Section: ${actualSectionKey}`);
      }
      
      // ✅ STEP 3: Check for custom content in college_template_sections
      const [customSections] = await connection.execute(
        `SELECT content, updated_at FROM college_template_sections 
         WHERE college_id = ? AND section_name = ? AND content IS NOT NULL`,
        [college_id, section_name.toLowerCase()]
      );
      
      if ((customSections as any[]).length > 0 && (customSections as any[])[0]?.content) {
        // Custom content exists - return JSON mode
        let content = (customSections as any[])[0].content;
        if (typeof content === 'string') {
          try { 
            content = JSON.parse(content); 
          } catch(e) {
            // Keep as is
          }
        }
        
        console.log('📤 [API] Returning custom content (JSON mode)');
        return NextResponse.json({ 
          success: true, 
          content: content,
          meta: { source: 'custom' }
        }, { headers: corsHeaders });
      }
      
      // ✅ STEP 4: Try to load section from template storage (HTML mode for swapping)
      if (actualTemplateId) {
        try {
          const sectionFilePath = path.join(
            STORAGE_BASE, 'templates', 
            `template_${actualTemplateId}`, 'sections', 
            `${actualSectionKey}.html`
          );
          
          console.log(`📂 [API] Looking for file: ${sectionFilePath}`);
          
          let htmlContent = await readFile(sectionFilePath, 'utf8');
          console.log(`📄 [API] Loaded section from file: ${sectionFilePath}`);
          
          // ✅ Get college data for placeholder replacement
          const [colleges] = await connection.execute(
            `SELECT id, name, email, phone, website, city, country, 
                    logo as college_logo, description as college_description,
                    principal_name, principal_message, student_count, faculty_count,
                    established_year, tagline, mission, vision
             FROM colleges WHERE id = ?`,
            [college_id]
          );
          
          const collegeData = (colleges as any[])[0] || {};
          
          // ✅ Replace placeholders with actual college data
          const replacements: Record<string, string> = {
            '{{college_name}}': collegeData.name || '',
            '{{college_logo}}': collegeData.college_logo || '/images/default-logo.png',
            '{{college_city}}': collegeData.city || '',
            '{{college_country}}': collegeData.country || '',
            '{{college_email}}': collegeData.email || '',
            '{{college_phone}}': collegeData.phone || '',
            '{{college_description}}': collegeData.college_description || '',
            '{{principal_name}}': collegeData.principal_name || '',
            '{{principal_message}}': collegeData.principal_message || '',
            '{{student_count}}': collegeData.student_count || '0',
            '{{faculty_count}}': collegeData.faculty_count || '0',
            '{{established_year}}': collegeData.established_year || '2020',
            '{{tagline}}': collegeData.tagline || '',
            '{{mission}}': collegeData.mission || '',
            '{{vision}}': collegeData.vision || ''
          };
          
          for (const [key, value] of Object.entries(replacements)) {
            htmlContent = htmlContent.replace(new RegExp(key, 'g'), value);
          }
          
          // Extract CSS from HTML if present
          let cssContent = '';
          const cssMatch = htmlContent.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
          if (cssMatch) {
            cssContent = cssMatch[1];
            htmlContent = htmlContent.replace(/<style[^>]*>[\s\S]*?<\/style>/i, '');
          }
          
          console.log('📤 [API] Returning HTML mode (section swapped or template section)');
          return NextResponse.json({ 
            success: true, 
            content: {
              html: htmlContent,
              css: cssContent
            },
            meta: {
              source: 'template',
              is_swapped: isSwapped,
              actual_template_id: actualTemplateId,
              section_key: actualSectionKey,
              swap_source: swapSourceTemplateId
            }
          }, { headers: corsHeaders });
          
        } catch (fileError) {
          console.log(`⚠️ [API] Section file not found: ${actualSectionKey}, falling back to JSON mode`);
        }
      }
      
      // ✅ STEP 5: Fallback - Return default JSON data from colleges table
      const [colleges] = await connection.execute(
        `SELECT id, name, description, mission, vision, established_year,
                logo, principal_name, student_count, faculty_count, city, country
         FROM colleges WHERE id = ?`,
        [college_id]
      );
      
      const collegeData = (colleges as any[])[0] || {};
      
      const defaultContent = {
        name: collegeData.name || 'Institution',
        shortDescription: collegeData.description || '',
        mission: collegeData.mission || 'To provide quality education that transforms lives.',
        vision: collegeData.vision || 'To be a center of excellence in education.',
        establishedYear: collegeData.established_year || '2010',
        college_logo: collegeData.logo || null,
        principal_name: collegeData.principal_name || null,
        student_count: collegeData.student_count || '0',
        faculty_count: collegeData.faculty_count || '0',
        city: collegeData.city || '',
        country: collegeData.country || ''
      };
      
      console.log('📤 [API] Returning default JSON mode (no custom content)');
      return NextResponse.json({ 
        success: true, 
        content: defaultContent,
        meta: { source: 'default' }
      }, { headers: corsHeaders });
      
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error('❌ [API] Error:', error);
    return NextResponse.json({ 
      error: 'Failed to fetch section content', 
      details: error instanceof Error ? error.message : 'Unknown error' 
    }, { status: 500, headers: corsHeaders });
  }
}

// Handle OPTIONS request for CORS preflight
export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}